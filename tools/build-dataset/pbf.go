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
	"time"

	"github.com/paulmach/osm"
	"github.com/paulmach/osm/osmpbf"
)

const europeExtract = "https://download.geofabrik.de/europe/europe-latest.osm.pbf"

type pbfWay struct {
	id    int64
	tags  map[string]string
	nodes []int64
}

// Two streaming passes avoid storing the large extract on a hosted runner.
// The resolved URL and ETag ensure both passes use the same snapshot.
func readPBF(ctx context.Context, source string) ([]outWay, [4]float64, time.Time, error) {
	first, url, etag, err := openPBF(ctx, source, "")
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

	second, _, _, err := openPBF(ctx, url, etag)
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

func openPBF(ctx context.Context, source, etag string) (io.ReadCloser, string, string, error) {
	if !strings.HasPrefix(source, "https://") && !strings.HasPrefix(source, "http://") {
		file, err := os.Open(source)
		return file, source, "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return nil, "", "", err
	}
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := http.DefaultClient.Do(req)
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
	return &pbfDownload{ctx: ctx, url: url, etag: tag, body: resp.Body, size: resp.ContentLength}, url, tag, nil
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
			if err := d.resume(); err != nil {
				return 0, err
			}
			d.readError = nil
		}
		n, err := d.body.Read(p)
		d.offset += int64(n)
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
	_ = d.body.Close()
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
		resp, err := http.DefaultClient.Do(req)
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
		log.Printf("resuming interrupted PBF download at byte %d", d.offset)
		d.body = resp.Body
		return nil
	}
	return errors.New("PBF resume failed")
}

func (d *pbfDownload) Close() error {
	return d.body.Close()
}
