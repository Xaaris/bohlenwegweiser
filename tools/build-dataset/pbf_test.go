package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPBFBuildGroupsAcrossWays(t *testing.T) {
	dir := t.TempDir()
	input, output := filepath.Join(dir, "source.pbf"), filepath.Join(dir, "data.json")
	if err := os.WriteFile(input, fixturePBF(false), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := run(output, input); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	var result dataset
	if err := json.Unmarshal(data, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Ways) != 2 || result.Ways[0].I != 10 || result.Ways[1].I != 11 ||
		result.Ways[1].C != 10 || len(result.Ways[0].G) != 2 {
		t.Fatalf("unexpected ways: %+v", result.Ways)
	}
	if result.OSMBase != "2023-11-14T22:13:20Z" {
		t.Fatalf("snapshot timestamp = %q", result.OSMBase)
	}
}

func TestPBFFailsOnMissingNode(t *testing.T) {
	input := filepath.Join(t.TempDir(), "incomplete.pbf")
	if err := os.WriteFile(input, fixturePBF(true), 0o600); err != nil {
		t.Fatal(err)
	}
	_, _, _, err := readPBF(context.Background(), input)
	if err == nil || !strings.Contains(err.Error(), "missing node") {
		t.Fatalf("expected missing-node error, got %v", err)
	}
}

func TestPBFIncompleteInputDoesNotReplaceOutput(t *testing.T) {
	dir := t.TempDir()
	input, output := filepath.Join(dir, "truncated.pbf"), filepath.Join(dir, "data.json")
	data := fixturePBF(false)
	if err := os.WriteFile(input, data[:len(data)-5], 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(output, []byte("previous"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := run(output, input); err == nil {
		t.Fatal("expected truncated PBF to fail")
	}
	actual, err := os.ReadFile(output)
	if err != nil || string(actual) != "previous" {
		t.Fatalf("previous output changed: %q, %v", actual, err)
	}
}

func TestPBFFailsIfSnapshotChanges(t *testing.T) {
	calls := 0
	matched := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.Header().Set("ETag", `"first"`)
		} else {
			matched = r.Header.Get("If-Match") == `"first"`
			w.Header().Set("ETag", `"second"`)
		}
		_, _ = w.Write(fixturePBF(false))
	}))
	defer server.Close()
	_, _, _, err := readPBF(context.Background(), server.URL)
	if !matched || err == nil || !strings.Contains(err.Error(), "identity") {
		t.Fatalf("expected changed-snapshot error, got %v", err)
	}
}

func TestPBFResumesInterruptedDownloads(t *testing.T) {
	data := fixturePBF(false)
	cut := len(data) / 2
	resumes := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"snapshot"`)
		if r.Header.Get("Range") == "" {
			w.Header().Set("Content-Length", fmt.Sprint(len(data)))
			_, _ = w.Write(data[:cut])
			return
		}
		resumes++
		if r.Header.Get("If-Match") != `"snapshot"` || r.Header.Get("Range") != fmt.Sprintf("bytes=%d-", cut) {
			t.Errorf("unexpected resume headers: %v", r.Header)
		}
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", cut, len(data)-1, len(data)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(data[cut:])
	}))
	defer server.Close()

	ways, _, _, err := readPBF(context.Background(), server.URL)
	if err != nil || len(ways) != 2 || resumes != 2 {
		t.Fatalf("ways = %d, resumes = %d, error = %v", len(ways), resumes, err)
	}
}

func TestPBFReconnectsWhenTheStreamGoesQuiet(t *testing.T) {
	defer func(previous time.Duration) { stallAfter = previous }(stallAfter)
	stallAfter = 50 * time.Millisecond

	data := fixturePBF(false)
	cut := len(data) / 2
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"snapshot"`)
		if r.Header.Get("Range") == "" {
			w.Header().Set("Content-Length", fmt.Sprint(len(data)))
			_, _ = w.Write(data[:cut])
			w.(http.Flusher).Flush()
			// Neither data nor an error: only the stall timer can end this.
			<-r.Context().Done()
			return
		}
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", cut, len(data)-1, len(data)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(data[cut:])
	}))
	defer server.Close()

	reader, _, _, err := openPBF(context.Background(), server.URL, "", "test")
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	got, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("read %d of %d bytes, error = %v", len(got), len(data), err)
	}
}

func TestPBFRejectsInvalidResume(t *testing.T) {
	for _, invalid := range []string{"etag", "range", "status", "empty"} {
		t.Run(invalid, func(t *testing.T) {
			data := fixturePBF(false)
			cut := len(data) / 2
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("ETag", `"snapshot"`)
				if r.Header.Get("Range") == "" {
					w.Header().Set("Content-Length", fmt.Sprint(len(data)))
					_, _ = w.Write(data[:cut])
					return
				}
				if invalid == "etag" {
					w.Header().Set("ETag", `"different"`)
				}
				start := cut
				if invalid == "range" {
					start++
				}
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(data)-1, len(data)))
				if invalid != "status" {
					w.WriteHeader(http.StatusPartialContent)
				}
				if invalid != "empty" {
					_, _ = w.Write(data[cut:])
				}
			}))
			defer server.Close()

			reader, _, _, err := openPBF(context.Background(), server.URL, "", "test")
			if err != nil {
				t.Fatal(err)
			}
			defer reader.Close()
			if _, err := io.ReadAll(reader); err == nil {
				t.Fatal("expected invalid resume to fail")
			}
		})
	}
}

// A tiny dense-node PBF keeps this integration test independent of downloads.
func fixturePBF(missing bool) []byte {
	field := func(n int, b []byte) []byte {
		out := binary.AppendUvarint(nil, uint64(n<<3|2))
		out = binary.AppendUvarint(out, uint64(len(b)))
		return append(out, b...)
	}
	number := func(n int, v uint64) []byte {
		return binary.AppendUvarint(binary.AppendUvarint(nil, uint64(n<<3)), v)
	}
	zigzag := func(n int64) uint64 { return uint64(n<<1) ^ uint64(n>>63) }
	packed := func(values ...int64) []byte {
		var out []byte
		for _, v := range values {
			out = binary.AppendUvarint(out, zigzag(v))
		}
		return out
	}
	bbox := append(number(1, zigzag(7e9)), number(2, zigzag(9e9))...)
	bbox = append(bbox, number(3, zigzag(54e9))...)
	bbox = append(bbox, number(4, zigzag(52e9))...)
	header := field(1, bbox)
	header = append(header, field(4, []byte("OsmSchema-V0.6"))...)
	header = append(header, field(4, []byte("DenseNodes"))...)
	header = append(header, number(32, 1700000000)...)
	var table []byte
	for _, s := range []string{"", "highway", "footway", "bridge", "boardwalk"} {
		table = append(table, field(1, []byte(s))...)
	}
	ids, lats, lons := []int64{1, 1, 1}, []int64{530000000, 1000, 2000}, []int64{80000000, 0, 0}
	if missing {
		ids, lats, lons = ids[:2], lats[:2], lons[:2]
	}
	dense := field(1, packed(ids...))
	dense = append(dense, field(8, packed(lats...))...)
	dense = append(dense, field(9, packed(lons...))...)
	way := func(id uint64, refs ...int64) []byte {
		out := number(1, id)
		out = append(out, field(2, []byte{1, 3})...)
		out = append(out, field(3, []byte{2, 4})...)
		return append(out, field(8, packed(refs...))...)
	}
	nodes := field(2, dense)
	ways := append(field(3, way(10, 1, 1)), field(3, way(11, 2, 1))...)
	block := append(field(1, table), field(2, nodes)...)
	block = append(block, field(2, ways)...)
	fileBlock := func(kind string, data []byte) []byte {
		blob := field(1, data)
		h := append(field(1, []byte(kind)), number(3, uint64(len(blob)))...)
		var size [4]byte
		binary.BigEndian.PutUint32(size[:], uint32(len(h)))
		return bytes.Join([][]byte{size[:], h, blob}, nil)
	}
	return append(fileBlock("OSMHeader", header), fileBlock("OSMData", block)...)
}
