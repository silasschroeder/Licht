package handlers

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

// sseCounter is a ResponseWriter+Flusher that only counts SSE events (the handler writes the
// "event: multi\n" header as its own Write call) and bytes; it keeps no body, so memory stays flat.
type sseCounter struct {
	h      http.Header
	events atomic.Int64
	bytes  atomic.Int64
}

func (c *sseCounter) Header() http.Header { return c.h }
func (c *sseCounter) WriteHeader(int)     {}
func (c *sseCounter) Flush()              {}
func (c *sseCounter) Write(p []byte) (int, error) {
	c.bytes.Add(int64(len(p)))
	if bytes.Equal(p, []byte("event: multi\n")) {
		c.events.Add(1)
	}
	return len(p), nil
}

func waitFor(b *testing.B, what string, cond func() bool) {
	b.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			b.Fatalf("timeout waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

// BenchmarkWatchAllInitialSync10k: one /api/watch/stream subscriber receiving the 10k-pod SYNC burst.
func BenchmarkWatchAllInitialSync10k(b *testing.B) {
	client := fakeScaleClient(b)
	for i := 0; i < b.N; i++ {
		c := &sseCounter{h: http.Header{}}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() { WatchAll(client)(c, httptest.NewRequest("GET", "/api/watch/stream", nil).WithContext(ctx)); close(done) }()
		waitFor(b, "SYNC burst", func() bool { return c.events.Load() >= 10000 })
		cancel()
		<-done
	}
}

// BenchmarkWatchAllFanout100: one pod update delivered to 100 concurrent SSE subscribers
// (time from Update until every subscriber has written the event).
func BenchmarkWatchAllFanout100(b *testing.B) {
	const subs = 100
	client := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "p", Namespace: "default"}})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cs := make([]*sseCounter, subs)
	for i := range cs {
		cs[i] = &sseCounter{h: http.Header{}}
		go WatchAll(client)(cs[i], httptest.NewRequest("GET", "/api/watch/stream", nil).WithContext(ctx))
	}
	waitFor(b, "initial SYNC", func() bool {
		for _, c := range cs {
			if c.events.Load() < 1 {
				return false
			}
		}
		return true
	})
	time.Sleep(200 * time.Millisecond) // shortcut: no signal for "watches registered", so give them time
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "p", Namespace: "default", Labels: map[string]string{"i": fmt.Sprint(i)}}}
		if _, err := client.CoreV1().Pods("default").Update(ctx, p, metav1.UpdateOptions{}); err != nil {
			b.Fatal(err)
		}
		want := int64(i + 2) // 1 SYNC + (i+1) updates
		waitFor(b, "fan-out", func() bool {
			for _, c := range cs {
				if c.events.Load() < want {
					return false
				}
			}
			return true
		})
	}
}
