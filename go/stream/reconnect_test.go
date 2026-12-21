package stream

import (
	"bufio"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSubscribeFirstOverlapDeduplication(t *testing.T) {
	broker := NewBroker()
	for i := 1; i <= 10; i++ {
		broker.Publish("TEXT_MESSAGE_CONTENT", fmt.Sprintf("chunk-%d", i))
	}

	// Simulate 5 live events arriving DURING the Postgres history query window.
	// Subscribe-first must buffer them on the live channel, receive them in history too,
	// and deduplicate the overlap with zero gaps and zero duplicate deliveries.
	broker.SetHistoryReadHook(func() {
		for i := 11; i <= 15; i++ {
			broker.Publish("TEXT_MESSAGE_CONTENT", fmt.Sprintf("window-chunk-%d", i))
		}
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var received []Event
	seen15 := make(chan struct{})
	doneCh := make(chan struct{})
	var deduped int
	var streamErr error

	go func() {
		defer close(doneCh)
		deduped, streamErr = broker.ReconnectAndStream(ctx, 5, func(ev Event) error {
			received = append(received, ev)
			if ev.Seq == 15 {
				close(seen15)
			}
			if ev.Seq == 20 {
				cancel()
			}
			return nil
		})
	}()

	// Wait deterministically until history (seq 6..15) has been emitted, then publish live tail 16..20.
	// Because liveCh is FIFO, seq 11..15 buffered during the query window are guaranteed to be
	// drained and deduplicated before seq 16..20 are delivered.
	select {
	case <-seen15:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for history replay up to seq 15")
	}
	broker.SetHistoryReadHook(nil)
	for i := 16; i <= 20; i++ {
		broker.Publish("TEXT_MESSAGE_CONTENT", fmt.Sprintf("live-tail-%d", i))
	}

	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for ReconnectAndStream to receive seq 20")
	}

	if streamErr != nil {
		t.Fatalf("unexpected ReconnectAndStream error: %v", streamErr)
	}
	if deduped < 5 {
		t.Fatalf("expected at least 5 overlapping events deduplicated, got %d", deduped)
	}
	if len(received) != 15 {
		t.Fatalf("expected exactly 15 events (seq 6..20), got %d", len(received))
	}
	for i, ev := range received {
		wantSeq := int64(6 + i)
		if ev.Seq != wantSeq {
			t.Fatalf("index %d: expected seq %d, got %d", i, wantSeq, ev.Seq)
		}
	}
}

func TestConcurrentPublishAndReconnectRaceStress(t *testing.T) {
	const totalEvents = 300
	broker := NewBroker()

	// Pre-populate a small prefix so reconnectors with non-zero Last-Event-ID start realistically.
	for i := 1; i <= 20; i++ {
		broker.Publish("TEXT_MESSAGE_CONTENT", fmt.Sprintf("init-%d", i))
	}

	startCursors := []int64{0, 5, 10, 15, 20, 40, 80, 120}
	var wg sync.WaitGroup
	errCh := make(chan error, len(startCursors))

	// Producer goroutine emitting events 21..300 concurrently with reconnectors.
	go func() {
		for i := 21; i <= totalEvents; i++ {
			broker.Publish("TEXT_MESSAGE_CONTENT", fmt.Sprintf("concurrent-%d", i))
			if i%10 == 0 {
				time.Sleep(time.Millisecond)
			}
		}
	}()

	for _, cursor := range startCursors {
		wg.Add(1)
		go func(lastSeq int64) {
			defer wg.Done()
			// Stagger reconnect starts so viewers join mid-flight at different points.
			if lastSeq > 20 {
				time.Sleep(time.Duration(lastSeq/10) * time.Millisecond)
			}

			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()

			expectedNext := lastSeq + 1
			var lastReceived int64 = lastSeq
			_, err := broker.ReconnectAndStream(ctx, lastSeq, func(ev Event) error {
				if ev.Seq != expectedNext {
					return fmt.Errorf("viewer(lastSeq=%d): expected seq %d, got %d", lastSeq, expectedNext, ev.Seq)
				}
				expectedNext++
				lastReceived = ev.Seq
				if ev.Seq == totalEvents {
					cancel()
				}
				return nil
			})
			if err != nil {
				errCh <- err
				return
			}
			if lastReceived != totalEvents {
				errCh <- fmt.Errorf("viewer(lastSeq=%d): stopped at seq %d, want %d", lastSeq, lastReceived, totalEvents)
			}
		}(cursor)
	}

	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Error(err)
	}
}

func TestSSEHandlerLastEventID(t *testing.T) {
	broker := NewBroker()
	for i := 1; i <= 4; i++ {
		broker.Publish("TEXT_MESSAGE_CONTENT", fmt.Sprintf("delta-%d", i))
	}

	srv := httptest.NewServer(broker.SSEHandler())
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL, nil)
	if err != nil {
		t.Fatalf("failed to build request: %v", err)
	}
	req.Header.Set("Last-Event-ID", "2")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("SSE request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("expected text/event-stream, got %q", ct)
	}

	scanner := bufio.NewScanner(resp.Body)
	var ids []string
	publishedLive := false

	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "id: ") {
			id := strings.TrimPrefix(line, "id: ")
			ids = append(ids, id)
			if id == "4" && !publishedLive {
				publishedLive = true
				broker.Publish("RUN_FINISHED", "complete")
			}
			if id == "5" {
				cancel()
				break
			}
		}
	}

	want := []string{"3", "4", "5"}
	if len(ids) != len(want) {
		t.Fatalf("expected SSE ids %v, got %v", want, ids)
	}
	for i := range want {
		if ids[i] != want[i] {
			t.Fatalf("id[%d]: expected %q, got %q", i, want[i], ids[i])
		}
	}
}
