package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// wsConn wraps a hijacked RFC 6455 WebSocket connection with mutex-safe text frame writes.
type wsConn struct {
	conn net.Conn
	rw   *bufio.ReadWriter
	mu   sync.Mutex
}

func upgradeWebSocket(w http.ResponseWriter, r *http.Request) (*wsConn, error) {
	key := r.Header.Get("Sec-WebSocket-Key")
	if key == "" {
		return nil, fmt.Errorf("missing Sec-WebSocket-Key")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		return nil, fmt.Errorf("hijacking unsupported")
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return nil, err
	}

	h := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(h[:])

	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := rw.WriteString(resp); err != nil {
		conn.Close()
		return nil, err
	}
	if err := rw.Flush(); err != nil {
		conn.Close()
		return nil, err
	}

	wc := &wsConn{conn: conn, rw: rw}
	return wc, nil
}

func (wc *wsConn) WriteText(payload []byte) error {
	wc.mu.Lock()
	defer wc.mu.Unlock()

	_ = wc.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	var header [10]byte
	header[0] = 0x81 // FIN + Text frame
	n := len(payload)
	hLen := 2
	switch {
	case n <= 125:
		header[1] = byte(n)
	case n <= 65535:
		header[1] = 126
		binary.BigEndian.PutUint16(header[2:4], uint16(n))
		hLen = 4
	default:
		header[1] = 127
		binary.BigEndian.PutUint64(header[2:10], uint64(n))
		hLen = 10
	}

	if _, err := wc.rw.Write(header[:hLen]); err != nil {
		return err
	}
	if _, err := wc.rw.Write(payload); err != nil {
		return err
	}
	return wc.rw.Flush()
}

func (wc *wsConn) WritePong(payload []byte) {
	wc.mu.Lock()
	defer wc.mu.Unlock()
	if len(payload) > 125 {
		payload = payload[:125]
	}
	_ = wc.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_, _ = wc.rw.Write([]byte{0x8A, byte(len(payload))})
	if len(payload) > 0 {
		_, _ = wc.rw.Write(payload)
	}
	_ = wc.rw.Flush()
}

// ReadLoop drains incoming frames (handling ping/close) until client disconnects.
func (wc *wsConn) ReadLoop(done chan<- struct{}) {
	defer close(done)
	defer wc.conn.Close()

	var hdr [2]byte
	for {
		if _, err := io.ReadFull(wc.rw, hdr[:]); err != nil {
			return
		}
		opcode := hdr[0] & 0x0F
		masked := (hdr[1] & 0x80) != 0
		length := uint64(hdr[1] & 0x7F)

		if length == 126 {
			var ext [2]byte
			if _, err := io.ReadFull(wc.rw, ext[:]); err != nil {
				return
			}
			length = uint64(binary.BigEndian.Uint16(ext[:]))
		} else if length == 127 {
			var ext [8]byte
			if _, err := io.ReadFull(wc.rw, ext[:]); err != nil {
				return
			}
			length = binary.BigEndian.Uint64(ext[:])
		}

		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(wc.rw, mask[:]); err != nil {
				return
			}
		}

		if length > 1<<20 {
			return
		}
		buf := make([]byte, length)
		if length > 0 {
			if _, err := io.ReadFull(wc.rw, buf); err != nil {
				return
			}
			if masked {
				for i := range buf {
					buf[i] ^= mask[i%4]
				}
			}
		}

		if opcode == 0x8 { // Close
			return
		}
		if opcode == 0x9 { // Ping
			wc.WritePong(buf)
		}
	}
}

func isWebSocketRequest(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

// subscriber represents a connected WebSocket or SSE client.
type subscriber struct {
	ch      chan []byte
	dropped int
}

// streamHub fans out encoded JSON messages to all connected subscribers.
type streamHub struct {
	mu   sync.RWMutex
	subs map[*subscriber]struct{}
	buf  int
}

func newStreamHub(buf int) *streamHub {
	return &streamHub{
		subs: make(map[*subscriber]struct{}),
		buf:  buf,
	}
}

func (h *streamHub) Subscribe() *subscriber {
	s := &subscriber{ch: make(chan []byte, h.buf)}
	h.mu.Lock()
	h.subs[s] = struct{}{}
	h.mu.Unlock()
	return s
}

func (h *streamHub) Unsubscribe(s *subscriber) {
	h.mu.Lock()
	delete(h.subs, s)
	h.mu.Unlock()
}

func (h *streamHub) Broadcast(payload []byte, trackDrops bool) {
	h.mu.RLock()
	for s := range h.subs {
		if trackDrops && s.dropped > 0 {
			notice := []byte(fmt.Sprintf(`{"type":"alerts_dropped","count":%d}`, s.dropped))
			select {
			case s.ch <- notice:
				s.dropped = 0
			default:
			}
		}
		select {
		case s.ch <- payload:
		default:
			if trackDrops {
				s.dropped++
			}
		}
	}
	h.mu.RUnlock()
}

func (h *streamHub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.subs)
}

func serveStream(w http.ResponseWriter, r *http.Request, hub *streamHub) {
	if isWebSocketRequest(r) {
		ws, err := upgradeWebSocket(w, r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		sub := hub.Subscribe()
		defer hub.Unsubscribe(sub)

		done := make(chan struct{})
		go ws.ReadLoop(done)

		for {
			select {
			case <-done:
				return
			case msg := <-sub.ch:
				if err := ws.WriteText(msg); err != nil {
					return
				}
			}
		}
	}

	// Fallback: Server-Sent Events (supports python/corroborator.py, risk_scorer.py, curl)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("Access-Control-Allow-Origin", "*")

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	sub := hub.Subscribe()
	defer hub.Unsubscribe(sub)

	for {
		select {
		case <-r.Context().Done():
			return
		case msg := <-sub.ch:
			if _, err := fmt.Fprintf(w, "data: %s\n\n", msg); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}
