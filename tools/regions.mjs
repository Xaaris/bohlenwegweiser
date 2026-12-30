import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const names = [
  "europe",
  "australia-oceania",
  "north-america",
  "south-america",
  "asia",
  "africa",
  "central-america",
  "antarctica",
];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const requested = process.argv.slice(2);
if (requested.some((name) => !names.includes(name))) throw Error("Unknown region");
// Publish each successful region even if a later download fails.
if (requested.length > 1) {
  for (const [index, name] of requested.entries())
    execFileSync(process.execPath, [process.argv[1], name], {
      stdio: "inherit",
      env: { ...process.env, REGION_POSITION: `${index + 1}/${requested.length}` },
    });
  process.exit(0);
}
const manifest = [];
for (const name of names) {
  const file = name === "europe" ? "boardwalks.json" : name + ".json";
  const path = "public/" + file;
  if (requested.includes(name)) {
    const title = name
      .replaceAll("-", " ")
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const label = [process.env.REGION_POSITION, title].filter(Boolean).join(" ");
    const tmp = path + ".next";
    const source = name === "europe" ? "europe/europe" : name;
    execFileSync(
      "go",
      [
        "run",
        "./tools/build-dataset",
        "-region",
        label,
        "-from",
        process.env.PBF_DIR
          ? process.env.PBF_DIR + "/" + name + ".osm.pbf"
          : "https://download.geofabrik.de/" + source + "-latest.osm.pbf",
        "-out",
        tmp,
      ],
      { stdio: "inherit", env: { ...process.env, CGO_ENABLED: "0" } },
    );
    const data = read(tmp);
    const age = Date.now() - Date.parse(data.osmBase);
    const previous = existsSync(path) ? read(path).ways : [];
    const ids = new Set(previous.map((w) => w.i));
    const added = data.ways.filter((w) => !ids.has(w.i)).length;
    const removed = previous.length + added - data.ways.length;
    const [s, w, n, e] = data.bbox;
    if (
      !(
        age >= 0 &&
        age <= 14 * 86400000 &&
        data.ways.length > 0 &&
        data.ways.length >= previous.length * 0.95
      ) ||
      (name === "europe" && !(s <= 36 && w <= -10 && n >= 70 && e >= 30))
    )
      throw Error("Rejected snapshot for " + name);
    console.log(name, {
      added,
      removed,
      ways: data.ways.length,
      groups: new Set(data.ways.map((w) => w.c ?? w.i)).size,
    });
    renameSync(tmp, path);
  }
  if (!existsSync(path)) continue;
  const { ways, osmBase } = read(path);
  // Narrow longitude strips prevent Pacific islands from matching all of Europe.
  const strips = new Map();
  for (const way of ways) {
    const lat = way.g.map((p) => p[0]),
      lon = way.g.map((p) => p[1]);
    const west = Math.min(...lon),
      east = Math.max(...lon);
    const key = Math.floor(west / 10);
    const [s, w, n, e] = strips.get(key) ?? [90, 180, -90, -180];
    strips.set(key, [
      Math.min(s, ...lat),
      Math.min(w, west),
      Math.max(n, ...lat),
      Math.max(e, east),
    ]);
  }
  manifest.push({ file, osmBase, boxes: [...strips.values()] });
}
writeFileSync("src/regions.json", JSON.stringify(manifest, null, 2) + "\n");
