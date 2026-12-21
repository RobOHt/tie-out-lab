// Package stream implements Maxima's subscribe-first durable SSE reconnect pattern:
// subscribe to the live pub/sub channel BEFORE querying Postgres history, stream
// persisted history > Last-Event-ID, and drain buffered + live events skipping any
// sequence <= sentSeq to guarantee zero gaps and zero duplicate deliveries.
package stream

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// Event represents a monotonic, per-thread durable AG-UI SSE event.
type Event struct {
	Seq     int64
	Type    string
	Payload string
}

// Broker coordinates durable history storage and live subscriber fan-out.
type Broker struct {
	mu              sync.RWMutex
	nextSeq         int64
	history         []Event
	nextSubID       uint64
	subs            map[uint64]chan Event
	historyReadHook func()
}

// NewBroker constructs an empty, concurrency-safe durable stream broker.
func NewBroker() *Broker {
	return &Broker{
		subs: make(map[uint64]chan Event),
	}
}

// SetHistoryReadHook installs an optional test hook invoked right before
// reading persisted history (simulating events emitted during a Postgres query).
func (b *Broker) SetHistoryReadHook(fn func()) {
	b.mu.Lock()
	b.historyReadHook = fn
	b.mu.Unlock()
}

// Publish appends an event to durable history with the next monotonic sequence
// number and fans it out to every currently registered live subscriber.
func (b *Broker) Publish(eventType, payload string) Event {
	b.mu.Lock()
	b.nextSeq++
	ev := Event{
		Seq:     b.nextSeq,
		Type:    eventType,
		Payload: payload,
	}
	b.history = append(b.history, ev)
	for _, ch := range b.subs {
		ch <- ev
	}
	b.mu.Unlock()
	return ev
}

// Subscribe registers a buffered live channel and returns an idempotent unsubscribe func.
func (b *Broker) Subscribe(bufSize int) (uint64, <-chan Event, func()) {
	if bufSize <= 0 {
		bufSize = 4096
	}
	ch := make(chan Event, bufSize)

	b.mu.Lock()
	b.nextSubID++
	id := b.nextSubID
	b.subs[id] = ch
	b.mu.Unlock()

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			b.mu.Lock()
			if subCh, exists := b.subs[id]; exists {
				delete(b.subs, id)
				close(subCh)
			}
			b.mu.Unlock()
		})
	}
	return id, ch, unsubscribe
}

// HistoryAfter returns a snapshot of all persisted events with Seq > lastSeq.
func (b *Broker) HistoryAfter(lastSeq int64) []Event {
	b.mu.RLock()
	hook := b.historyReadHook
	b.mu.RUnlock()

	if hook != nil {
		hook()
	}

	b.mu.RLock()
	defer b.mu.RUnlock()

	var out []Event
	for _, ev := range b.history {
		if ev.Seq > lastSeq {
			out = append(out, ev)
		}
	}
	return out
}

// ReconnectAndStream implements the subscribe-first reconnect algorithm:
//  1. Subscribe to the live channel BEFORE querying persisted history.
//  2. Query persisted history with Seq > lastSeq.
//  3. Emit history in order, advancing sentSeq.
//  4. Drain buffered and live events, skipping any ev.Seq <= sentSeq.
//
// Returns the count of overlapping live events safely deduplicated.
func (b *Broker) ReconnectAndStream(
	ctx context.Context,
	lastSeq int64,
	emit func(Event) error,
) (deduped int, err error) {
	// Step 1: Subscribe to live pub/sub FIRST so no event emitted during the DB query can be lost.
	_, liveCh, unsubscribe := b.Subscribe(4096)
	defer unsubscribe()

	// Step 2: Query Postgres history > Last-Event-ID.
	history := b.HistoryAfter(lastSeq)

	// Step 3: Stream persisted history and advance the sentSeq high-water mark.
	sentSeq := lastSeq
	for _, ev := range history {
		if ev.Seq <= sentSeq {
			deduped++
			continue
		}
		if err := emit(ev); err != nil {
			return deduped, err
		}
		sentSeq = ev.Seq
	}

	// Step 4: Drain buffered + live events, deduplicating overlap against sentSeq.
	for {
		if ctx.Err() != nil {
			return deduped, nil
		}
		select {
		case <-ctx.Done():
			return deduped, nil
		case ev, ok := <-liveCh:
			if !ok {
				return deduped, nil
			}
			if ev.Seq <= sentSeq {
				deduped++
				continue
			}
			if err := emit(ev); err != nil {
				return deduped, err
			}
			sentSeq = ev.Seq
		}
	}
}

// FormatSSE serializes an Event into wire-format Server-Sent Events lines.
func FormatSSE(ev Event) string {
	return fmt.Sprintf("id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, ev.Payload)
}

// SSEHandler exposes a standard net/http Server-Sent Events endpoint honoring Last-Event-ID.
func (b *Broker) SSEHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}

		rawLastID := strings.TrimSpace(r.Header.Get("Last-Event-ID"))
		if rawLastID == "" {
			rawLastID = strings.TrimSpace(r.URL.Query().Get("last_event_id"))
		}

		var lastSeq int64
		if rawLastID != "" {
			parsed, err := strconv.ParseInt(rawLastID, 10, 64)
			if err != nil || parsed < 0 {
				http.Error(w, "invalid Last-Event-ID", http.StatusBadRequest)
				return
			}
			lastSeq = parsed
		}

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.WriteHeader(http.StatusOK)
		flusher.Flush()

		_, _ = b.ReconnectAndStream(r.Context(), lastSeq, func(ev Event) error {
			if _, err := fmt.Fprint(w, FormatSSE(ev)); err != nil {
				return err
			}
			flusher.Flush()
			return nil
		})
	}
}
