package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/paulmach/osm"
	"github.com/paulmach/osm/osmpbf"
)

const europeExtract = "https://download.geofabrik.de/europe/europe-latest.osm.pbf"

// A pass over Europe runs for tens of minutes, and on a hosted runner the log is
// the only window into it. Once a minute is enough to tell slow from stuck
// without burying the few lines that matter.
const progressEvery = time.Minute

// The mirror dropped the connection seven times in one local rebuild. Most drops
// surface as a read error, but a connection that just goes quiet would block
// until GitHub's 6-hour job limit, because nothing else times out a body read.
// Two minutes without a byte, on a stream that normally moves ~70 MB/s, is not
// a pause worth waiting out. A var so tests can shorten it.
var stallAfter = 2 * time.Minute

// The same limit applies to waiting for response headers; the default client
// would wait forever there too.
var httpClient = &http.Client{Transport: func() http.RoundTripper {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = stallAfter
	return t
}()}

type pbfWay struct {
	id    int64
	tags  map[string]string
	nodes []int64
}

// Two streaming passes avoid storing the large extract on a hosted runner.
// The resolved URL and ETag ensure both passes use the same snapshot.
func readPBF(ctx context.Context, source string) ([]outWay, [4]float64, time.Time, error) {
	first, url, etag, err := openPBF(ctx, source, "", "pass 1/2 (ways)")
	if err != nil {
		return nil, [4]float64{}, time.Time{}, err
	}
	scanner := osmpbf.New(ctx, first, runtime.GOMAXPROCS(0))
	scanner.SkipNodes = true
	scanner.SkipRelations = true
	scanner.FilterWay = func(way *osm.Way) bool {
		tags := way.TagMap()
		return isRelevant(tags) && looksLikeBoardwalk(tags)
	}
	header, err := scanner.Header()
	if err != nil || header == nil || header.Bounds == nil {
		_ = scanner.Close()
		_ = first.Close()
		if err == nil {
			err = errors.New("PBF has no coverage bounds")
		}
		return nil, [4]float64{}, time.Time{}, fmt.Errorf("reading PBF header: %w", err)
	}
	bounds := [4]float64{header.Bounds.MinLat, header.Bounds.MinLon, header.Bounds.MaxLat, header.Bounds.MaxLon}
	timestamp := header.ReplicationTimestamp
	var candidates []pbfWay
	needed := make(map[int64]struct{})
	for scanner.Scan() {
		way := scanner.Object().(*osm.Way)
		ids := make([]int64, len(way.Nodes))
		for i, node := range way.Nodes {
			ids[i] = int64(node.ID)
			needed[ids[i]] = struct{}{}
		}
		candidates = append(candidates, pbfWay{id: int64(way.ID), tags: way.TagMap(), nodes: ids})
	}
	err = errors.Join(scanner.Err(), scanner.Close(), first.Close())
	if err != nil {
		return nil, bounds, timestamp, fmt.Errorf("reading ways: %w", err)
	}
	if len(candidates) == 0 {
		return nil, bounds, timestamp, errors.New("PBF contains no boardwalk candidates")
	}
	log.Printf("read %d candidate ways; resolving %d nodes", len(candidates), len(needed))

	second, _, _, err := openPBF(ctx, url, etag, "pass 2/2 (nodes)")
	if err != nil {
		return nil, bounds, timestamp, err
	}
	scanner = osmpbf.New(ctx, second, runtime.GOMAXPROCS(0))
	scanner.SkipWays = true
	scanner.SkipRelations = true
	scanner.FilterNode = func(node *osm.Node) bool {
		_, ok := needed[int64(node.ID)]
		return ok
	}
	nodes := make(map[int64][2]float64, len(needed))
	for scanner.Scan() {
		node := scanner.Object().(*osm.Node)
		nodes[int64(node.ID)] = [2]float64{round5(node.Lat), round5(node.Lon)}
	}
	err = errors.Join(scanner.Err(), scanner.Close(), second.Close())
	if err != nil {
		return nil, bounds, timestamp, fmt.Errorf("reading nodes: %w", err)
	}

	ways := make([]outWay, 0, len(candidates))
	for _, way := range candidates {
		if len(way.nodes) < 2 {
			continue
		}
		geometry := make([][2]float64, 0, len(way.nodes))
		for _, id := range way.nodes {
			point, ok := nodes[id]
			if !ok {
				return nil, bounds, timestamp, fmt.Errorf("way %d references missing node %d", way.id, id)
			}
			geometry = append(geometry, point)
		}
		ways = append(ways, outWay{I: way.id, N: strings.TrimSpace(way.tags["name"]), T: pickTags(way.tags), G: geometry})
	}
	return ways, bounds, timestamp, nil
}

func openPBF(ctx context.Context, source, etag, label string) (io.ReadCloser, string, string, error) {
	if !strings.HasPrefix(source, "https://") && !strings.HasPrefix(source, "http://") {
		file, err := os.Open(source)
		if err != nil {
			return nil, source, "", err
		}
		info, err := file.Stat()
		if err != nil {
			_ = file.Close()
			return nil, source, "", err
		}
		return &pbfFile{file: file, progress: newProgress(label, info.Size())}, source, "", nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return nil, "", "", err
	}
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, "", "", err
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, "", "", fmt.Errorf("downloading PBF: HTTP %d", resp.StatusCode)
	}
	if resp.Header.Get("ETag") == "" || (etag != "" && resp.Header.Get("ETag") != etag) {
		_ = resp.Body.Close()
		return nil, "", "", errors.New("PBF snapshot identity is missing or changed")
	}
	if resp.ContentLength < 0 {
		_ = resp.Body.Close()
		return nil, "", "", errors.New("PBF response has no content length")
	}
	url, tag := resp.Request.URL.String(), resp.Header.Get("ETag")
	d := &pbfDownload{
		ctx: ctx, url: url, etag: tag, body: resp.Body, size: resp.ContentLength,
		progress: newProgress(label, resp.ContentLength),
	}
	// Closing the body is the only way to interrupt a blocked read; the read then
	// fails and the ordinary resume path takes over. Read arms the timer.
	d.stall = time.AfterFunc(stallAfter, func() {
		d.stalled.Store(true)
		d.mu.Lock()
		defer d.mu.Unlock()
		_ = d.body.Close()
	})
	d.stall.Stop()
	return d, url, tag, nil
}

// pbfFile reports progress for offline runs (-from path) the same way.
type pbfFile struct {
	file     *os.File
	progress *progress
}

func (f *pbfFile) Read(p []byte) (int, error) {
	n, err := f.file.Read(p)
	f.progress.add(n)
	return n, err
}

func (f *pbfFile) Close() error {
	f.progress.finish()
	return f.file.Close()
}

// progress logs how far a pass has got, at most once per progressEvery.
type progress struct {
	label   string
	size    int64
	done    int64
	start   time.Time
	logged  time.Time
	resumes int
}

func newProgress(label string, size int64) *progress {
	now := time.Now()
	return &progress{label: label, size: size, start: now, logged: now}
}

func (p *progress) add(n int) {
	p.done += int64(n)
	if time.Since(p.logged) < progressEvery {
		return
	}
	p.logged = time.Now()
	rate := float64(p.done) / time.Since(p.start).Seconds()
	line := fmt.Sprintf("%s: %s, %.0f MB/s", p.label, p.position(), rate/1e6)
	if rate > 0 {
		left := time.Duration(float64(p.size-p.done) / rate * float64(time.Second))
		if left < time.Minute {
			line += ", under a minute left"
		} else {
			line += ", about " + roughDuration(left) + " left"
		}
	}
	log.Print(line)
}

func (p *progress) position() string {
	percent := 0.0
	if p.size > 0 {
		percent = float64(p.done) / float64(p.size) * 100
	}
	return fmt.Sprintf("%.1f / %.1f GB (%.0f%%)", float64(p.done)/1e9, float64(p.size)/1e9, percent)
}

func (p *progress) finish() {
	took := roughDuration(time.Since(p.start))
	if p.done < p.size {
		log.Printf("%s: stopped at %s after %s", p.label, p.position(), took)
		return
	}
	if p.resumes == 0 {
		log.Printf("%s: done in %s", p.label, took)
		return
	}
	log.Printf("%s: done in %s, %d reconnects", p.label, took, p.resumes)
}

func roughDuration(d time.Duration) string {
	switch {
	case d < time.Minute:
		return "under a minute"
	case d < time.Hour:
		return fmt.Sprintf("%d min", int(d.Minutes()))
	default:
		return fmt.Sprintf("%dh %02dmin", int(d.Hours()), int(d.Minutes())%60)
	}
}

// pbfDownload resumes a dropped stream without mixing snapshots or storing the
// extract on disk. A partial response must cover exactly the remaining bytes.
type pbfDownload struct {
	ctx       context.Context
	url       string
	etag      string
	body      io.ReadCloser
	size      int64
	offset    int64
	readError error
	retries   int
	progress  *progress
	stall     *time.Timer
	stalled   atomic.Bool
	// Guards body against the stall timer closing it while resume swaps it.
	mu sync.Mutex
}

func (d *pbfDownload) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	for {
		if d.offset == d.size {
			return 0, io.EOF
		}
		if d.readError != nil {
			if err := d.ctx.Err(); err != nil {
				return 0, err
			}
			if d.retries == 3 {
				return 0, fmt.Errorf("PBF download stopped at byte %d: %w", d.offset, d.readError)
			}
			d.retries++
			d.progress.resumes++
			if d.stalled.Swap(false) {
				log.Printf("%s: no data for %s at %s, reconnecting", d.progress.label, stallAfter, d.progress.position())
			} else {
				log.Printf("%s: connection dropped at %s, resuming", d.progress.label, d.progress.position())
			}
			if err := d.resume(); err != nil {
				return 0, err
			}
			d.readError = nil
		}
		// Armed only while blocked on the network, so a decoder that is slow to
		// ask for more is never mistaken for a silent connection.
		d.stall.Reset(stallAfter)
		n, err := d.body.Read(p)
		d.stall.Stop()
		d.offset += int64(n)
		d.progress.add(n)
		if err != nil {
			d.readError = err
		}
		if n > 0 {
			d.retries = 0
			return n, nil
		}
		if err == nil {
			return 0, nil
		}
	}
}

func (d *pbfDownload) resume() error {
	d.mu.Lock()
	_ = d.body.Close()
	d.mu.Unlock()
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-d.ctx.Done():
				return d.ctx.Err()
			case <-time.After(time.Duration(attempt) * time.Second):
			}
		}
		req, err := http.NewRequestWithContext(d.ctx, http.MethodGet, d.url, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("If-Match", d.etag)
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", d.offset))
		resp, err := httpClient.Do(req)
		if err != nil {
			if attempt == 2 {
				return fmt.Errorf("resuming PBF at byte %d: %w", d.offset, err)
			}
			continue
		}
		wantRange := fmt.Sprintf("bytes %d-%d/%d", d.offset, d.size-1, d.size)
		if resp.StatusCode != http.StatusPartialContent || resp.Header.Get("ETag") != d.etag ||
			resp.Header.Get("Content-Range") != wantRange {
			_ = resp.Body.Close()
			return fmt.Errorf("resuming PBF at byte %d: snapshot or byte range changed", d.offset)
		}
		d.mu.Lock()
		d.body = resp.Body
		d.mu.Unlock()
		return nil
	}
	return errors.New("PBF resume failed")
}

func (d *pbfDownload) Close() error {
	d.stall.Stop()
	d.progress.finish()
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.body.Close()
}
