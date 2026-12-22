#!/usr/bin/env bash
# Runs the matching behind "play …" (enum LivSiriMatch in LivSiriIntents.swift) on
# the Mac runner: names that contain ordinary words stay whole, and the scores are
# the same as Listen's search (listen-search-rank.js). Used by ios-compile.yml.
set -euo pipefail
SRC="$(dirname "$0")/../ios/App/App/LivSiriIntents.swift"
OUT="$(mktemp -d)/main.swift"
{ echo "import Foundation"; awk '/^enum LivSiriMatch \{/{on=1} on{print} on&&/^\}/{exit}' "$SRC"; cat <<'SWIFT'
var bad = 0
func check(_ ok: Bool, _ what: String) { print((ok ? "ok: " : "::error::") + what); if !ok { bad += 1 } }
func parsed(_ raw: String, _ text: String, latest: Bool = false, _ kinds: Set<LivSiriMatch.Kind>? = nil) {
    let a = LivSiriMatch.parse(raw)
    check(a.text == text && a.latest == latest && (kinds == nil || a.kinds == kinds!), "\"\(raw)\" → \"\(a.text)\" latest=\(a.latest) \(a.kinds.count) kinds")
}
let all = Set(LivSiriMatch.Kind.allCases)
for name in ["New Order", "The White Album", "Song 2", "Pet Sounds", "Your Song", "Radiohead", "Live Forever", "This American Life"] { parsed(name, name, all) }
parsed("Olivia Rodrigo in Liv", "Olivia Rodrigo", all)
parsed("The Rest Is History on live", "The Rest Is History", all)
parsed("the latest episode of The Daily", "The Daily", latest: true, all)
parsed("latest Hard Fork podcast", "Hard Fork", latest: true, [.show, .episode])
parsed("the podcast Serial", "Serial", [.show, .episode])
parsed("the song Hello", "Hello", [.music])
parsed("my dinner playlist in Liv", "dinner", [.music])
parsed("the audiobook Emma", "Emma", [.book])
for p in ["", "music", "some music in Liv", "Liv", "something", "my queue"] { check(LivSiriMatch.isPlainPlay(p), "plain play: \"\(p)\"") }
for p in ["The Music", "Queen", "Rain"] { check(p == "The Music" || !LivSiriMatch.isPlainPlay(p), "not a plain play: \"\(p)\"") }
func scored(_ q: String, _ n: String, _ want: Double) { let s = LivSiriMatch.score(q, n); check(abs(s - want) < 0.0001, "score(\(q), \(n)) = \(s), Listen's search says \(want)") }
@@SCORES@@
if bad > 0 { exit(1) }
SWIFT
} > "$OUT"
# The expected scores come from the JavaScript itself.
node --input-type=module - "$OUT" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const { nameScore } = await import(`${process.cwd()}/listen-search-rank.js`);
const pairs = [["olivia rodrigo", "Olivia Rodrigo"], ["this american life", "This American Life Live"], ["american life", "This American Life"], ["beyonce", "Beyoncé"], ["simon and garfunkel", "Simon & Garfunkel"], ["daily", "The Daily"], ["rest history", "The Rest Is History"], ["hello", "Goodbye"], ["dont stop", "Don’t Stop Me Now"], ["life american", "This American Life"]];
const f = process.argv[2];
writeFileSync(f, readFileSync(f, "utf8").replace("@@SCORES@@", pairs.map(([q, n]) => `scored(${JSON.stringify(q)}, ${JSON.stringify(n)}, ${nameScore(q, n)})`).join("\n")));
JS
swiftc -o "${OUT%.swift}" "$OUT"
"${OUT%.swift}"
