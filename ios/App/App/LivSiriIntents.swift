import Foundation
import AppIntents
import MediaIntents
import GeoToolbox
import MusicKit
import Capacitor

// What Siri can do in Liv (SIRI_DESIGN.md).
//
//   Listen   "Play <song / artist / album / playlist / show / station / book /
//            sound> in Liv" — Apple's audio schemas (iOS 27). A plain "play"
//            resumes what was last playing, else starts the queue (owner, 2026-12-22).
//   Calendar "Add an event" and Tasks "Add a reminder" — the calendar and
//            reminders schemas.
//   Groceries, a new email, resume — App Shortcuts with set phrases
//            (LivShortcuts in MainViewController.swift).
//
// These run in the app's process, often with the phone locked and no web view, so
// they use only the snapshot, MusicKit and the native players. Adding something
// is sent to Liv's server at once, or kept for the page to file (LivSiriSync). Anything the
// household shares is confirmed first (assistant decision 18; not tasks on the owner's phone). Finance, Health,
// Documents and the Safe are never reachable from here.

struct LivSiriError: Error, CustomLocalizedStringResourceConvertible {
    let localizedStringResource: LocalizedStringResource
    init(_ message: LocalizedStringResource) { localizedStringResource = message }

    static let notReady = LivSiriError("Open Liv once and sign in, then try again.")
    static let nothingToResume = LivSiriError("There's nothing to resume in Liv, and the queue is empty.")
    static let cantPlay = LivSiriError("Liv couldn't play that.")
    static let noAppleMusic = LivSiriError("Liv isn't connected to Apple Music. Open Listen in Liv and sign in first.")
}

// MARK: - Reading the snapshot

struct LivSiriLibrary {
    let snap: JSObject

    static func load() throws -> LivSiriLibrary {
        guard let s = LivSiriStore.snapshot() else { throw LivSiriError.notReady }
        return LivSiriLibrary(snap: s)
    }

    static func text(_ o: JSObject?, _ key: String) -> String { (o?[key] as? String) ?? "" }
    static func list(_ o: JSObject?, _ key: String) -> [JSObject] { ((o?[key] as? JSArray) ?? []).compactMap { $0 as? JSObject } }

    var uid: String { Self.text(snap, "uid") }
    var madeAt: Date { Date(timeIntervalSince1970: ((snap["at"] as? Double) ?? 0) / 1000) }
    var resume: JSObject? { snap["resume"] as? JSObject }
    var shows: [JSObject] { Self.list(snap, "shows") }
    var stations: [JSObject] { Self.list(snap, "stations") }
    var books: [JSObject] { Self.list(snap, "books") }
    var playlists: [JSObject] { Self.list(snap, "playlists") }
    var ambient: [JSObject] {
        Self.list(snap, "ambient").filter { ($0["layer"] as? JSObject).map(LivAmbientPlugin.siriCanPlay) ?? false }
    }
    var calendars: [JSObject] { Self.list(snap, "calendars") }

    func episode(_ id: String) -> (episode: JSObject, show: JSObject)? {
        for show in shows {
            if let e = Self.list(show, "episodes").first(where: { Self.text($0, "id") == id }) { return (e, show) }
        }
        return nil
    }
    func item(_ id: String) -> JSObject? {
        episode(id)?.episode ?? stations.first { Self.text($0, "id") == id }
            ?? books.flatMap { Self.list($0, "items") }.first { Self.text($0, "id") == id }
    }
}

// MARK: - Playing (main thread)

@MainActor
enum LivSiriPlayer {
    static func play(_ items: [JSObject], from lib: LivSiriLibrary) throws {
        let p = lib.snap["playback"] as? JSObject
        let ok = LivTtsPlugin.shared.siriPlay(
            items, voiceId: p?["voiceId"] as? String,
            rate: (p?["rate"] as? Double) ?? 1, speechSpeed: (p?["speechSpeed"] as? Double) ?? 1)
        guard ok else { throw LivSiriError.cantPlay }
        LivSiriMusic.pending = []
        NotificationCenter.default.post(name: LivSiriStore.changed, object: nil)
    }

    // What's loaded carries on; else Apple Music's own queue; else the snapshot's
    // "what the play button would start", from the spot last reached.
    static func resume() async throws {
        if LivTtsPlugin.shared.siriResume() { return }
        if LivSiriStore.musicPlayedLast, MusicAuthorization.currentStatus == .authorized {
            let player = ApplicationMusicPlayer.shared
            if player.queue.currentEntry != nil {
                if player.state.playbackStatus != .playing { try await player.play() }
                return
            }
        }
        let lib = try LivSiriLibrary.load()
        var items = LivSiriLibrary.list(lib.resume, "items")
        if let spot = LivTtsPlugin.lastSpot(), spot.at > lib.madeAt {
            if let i = items.firstIndex(where: { LivSiriLibrary.text($0, "id") == spot.id }) {
                items = Array(items.dropFirst(spot.played ? i + 1 : i))
            } else if !spot.played, let it = lib.item(spot.id) {
                items.insert(it, at: 0)
            }
            if !spot.played, !items.isEmpty, LivSiriLibrary.text(items[0], "id") == spot.id, LivSiriLibrary.text(items[0], "kind") == "audio" {
                items[0]["startPosition"] = spot.position
            }
        }
        if !items.isEmpty { return try play(items, from: lib) }
        let specs = LivSiriLibrary.list(lib.resume, "songs")
        guard !specs.isEmpty else { throw LivSiriError.nothingToResume }
        try await play(songs: try await songs(for: specs))
    }

    static func play(songs all: [Song], shuffle: Bool = false) async throws {
        let songs = Array((shuffle ? all.shuffled() : all).prefix(25))
        guard !songs.isEmpty else { throw LivSiriError.cantPlay }
        LivTtsPlugin.shared.siriMakeWay()
        let player = ApplicationMusicPlayer.shared
        player.queue = ApplicationMusicPlayer.Queue(for: songs)
        do { try await player.play() } catch {
            // The first play after a new queue sometimes fails (AppleMusicPlugin.startPlayback).
            try await Task.sleep(nanoseconds: 400_000_000)
            try await player.prepareToPlay()
            try await player.play()
        }
        LivSiriStore.musicPlayedLast = true
        LivSiriMusic.pending = songs.map { s in
            ["songId": s.id.rawValue, "title": s.title, "artist": s.artistName, "album": s.albumTitle ?? "",
             "artworkUrl": s.artwork?.url(width: 400, height: 400)?.absoluteString ?? ""]
        }
        NotificationCenter.default.post(name: LivSiriStore.changed, object: nil)
    }

    // What the page takes over: from the song playing now, on.
    static func songsFromCurrent(_ all: [[String: Any]]) -> [[String: Any]] {
        guard let entry = ApplicationMusicPlayer.shared.queue.currentEntry, case .song(let now)? = entry.item,
              let i = all.firstIndex(where: { ($0["songId"] as? String) == now.id.rawValue }) else { return [] }
        return Array(all[i...])
    }

    static func needAppleMusic() throws {
        guard MusicAuthorization.currentStatus == .authorized else { throw LivSiriError.noAppleMusic }
    }

    // Saved songs → Apple Music songs, in order: by id, or by title and artist for
    // the few saved without one.
    static func songs(for specs: [JSObject]) async throws -> [Song] {
        try needAppleMusic()
        let wanted = Array(specs.prefix(25))
        let ids = wanted.map { LivSiriLibrary.text($0, "songId") }.filter { !$0.isEmpty }
        var byId: [String: Song] = [:]
        if !ids.isEmpty {
            let found = try await MusicCatalogResourceRequest<Song>(matching: \.id, memberOf: ids.map { MusicItemID($0) }).response()
            for s in found.items { byId[s.id.rawValue] = s }
        }
        var out: [Song] = []
        var searches = 0
        for spec in wanted {
            if let s = byId[LivSiriLibrary.text(spec, "songId")] { out.append(s); continue }
            let title = LivSiriLibrary.text(spec, "title"), artist = LivSiriLibrary.text(spec, "artist")
            guard LivSiriLibrary.text(spec, "songId").isEmpty, !title.isEmpty, searches < 8 else { continue }
            searches += 1
            var request = MusicCatalogSearchRequest(term: "\(title) \(artist)", types: [Song.self])
            request.limit = 3
            let hits = (try? await request.response())?.songs ?? []
            if let hit = hits.first(where: { LivSiriMatch.score(title, $0.title) >= 0.7 && (artist.isEmpty || LivSiriMatch.score(artist, $0.artistName) >= 0.55) }) { out.append(hit) }
        }
        return out
    }

    static func songs(in tracks: MusicItemCollection<Track>?) -> [Song] {
        (tracks ?? []).compactMap { if case .song(let s) = $0 { return s } else { return nil } }
    }
}

// MARK: - Matching (the same scoring as Listen's search: listen-search-rank.js)

enum LivSiriMatch {
    static func fold(_ s: String) -> String {
        let plain = s.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US")).lowercased()
            .replacingOccurrences(of: "&", with: " and ")
            .replacingOccurrences(of: "['’]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "[^a-z0-9]+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        return plain.hasPrefix("the ") ? String(plain.dropFirst(4)) : plain
    }

    static func score(_ query: String, _ name: String) -> Double {
        let q = fold(query), n = fold(name)
        if q.isEmpty || n.isEmpty { return 0 }
        if q == n { return 1 }
        let qt = q.split(separator: " "), nt = n.split(separator: " ")
        let extra = Double(max(0, nt.count - qt.count))
        if n.hasPrefix(q + " ") { return max(0.7, 0.86 - 0.03 * extra) }
        if n.hasPrefix(q) { return 0.8 }
        if (" " + n + " ").contains(" " + q + " ") { return max(0.55, 0.72 - 0.03 * extra) }
        let hits = Double(qt.filter { nt.contains($0) }.count)
        let coverage = hits / Double(qt.count), precision = hits / Double(nt.count)
        return coverage == 1 ? 0.5 + 0.15 * precision : 0.45 * coverage * precision
    }

    // A title, or a title with its artist / show / author.
    static func score(_ query: String, _ title: String, by sub: String) -> Double {
        let own = score(query, title)
        if sub.isEmpty { return own }
        let q = query.replacingOccurrences(of: " by ", with: " ", options: .caseInsensitive)
        return max(own, 0.95 * max(score(q, "\(title) \(sub)"), score(q, "\(sub) \(title)")))
    }

    enum Kind: CaseIterable { case music, show, episode, station, book, ambient }

    struct Asked { var text: String; var kinds: Set<Kind>; var latest: Bool }

    // "the latest episode of The Daily" → The Daily, newest; "Olivia Rodrigo in Liv" → Olivia Rodrigo.
    static func parse(_ raw: String) -> Asked {
        var t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        func drop(_ pattern: String) -> Bool {
            let r = t.replacingOccurrences(of: pattern, with: "", options: [.regularExpression, .caseInsensitive]).trimmingCharacters(in: .whitespaces)
            let hit = r != t
            if hit && !r.isEmpty { t = r }
            return hit
        }
        _ = drop("\\s+(in|on|with|using)\\s+(liv|live)$")
        // Names keep their words: "New Order", "The White Album", "Song 2" and "Pet Sounds" stay whole.
        let latest = drop("^(the\\s+)?(latest|newest|most recent)\\s+((episode\\s+)?(of|from)\\s+)?(?=\\S)")
        var kinds = Set(Kind.allCases)
        if drop("^(the\\s+)?podcasts?\\s+(?=\\S)") || drop("\\s+podcast$") { kinds = [.show, .episode] }
        else if drop("^(the\\s+)?(audio\\s?book)\\s+(?=\\S)") || drop("\\s+(audio\\s?book)$") { kinds = [.book] }
        else if drop("^the\\s+(song|album|artist|band)\\s+(?=\\S)") || drop("^((the|my)\\s+)?playlist\\s+(?=\\S)") { kinds = [.music] }
        else if drop("\\s+playlist$") { _ = drop("^(the|my)\\s+"); kinds = [.music] }
        return Asked(text: t, kinds: kinds, latest: latest)
    }

    private static let plain: Set<String> = ["", "music", "some music", "my music", "something", "anything", "audio", "liv", "live", "listen", "queue", "my queue", "up next", "resume"]
    static func isPlainPlay(_ raw: String) -> Bool { plain.contains(fold(parse(raw).text)) }
}

// MARK: - Audio entities (iOS 27 schemas)

private func shown(_ title: String, _ subtitle: String = "") -> DisplayRepresentation {
    subtitle.isEmpty ? DisplayRepresentation(title: "\(title)") : DisplayRepresentation(title: "\(title)", subtitle: "\(subtitle)")
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.artist)
struct LivArtistEntity {
    static let defaultQuery = LivArtistQuery()
    let id: String
    var name: String
    var displayRepresentation: DisplayRepresentation { shown(name) }

    init(id: String, name: String) { self.id = id; self.name = name }
    init(_ a: Artist) { self.init(id: a.id.rawValue, name: a.name) }

    struct LivArtistQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivArtistEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .artist(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivArtistEntity] {
            guard !identifiers.isEmpty else { return [] }
            return try await MusicCatalogResourceRequest<Artist>(matching: \.id, memberOf: identifiers.map { MusicItemID($0) }).response().items.map { LivArtistEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.album)
struct LivAlbumEntity {
    static let defaultQuery = LivAlbumQuery()
    let id: String
    var title: String
    var artistName: String
    var artists: [LivArtistEntity]
    var universalProductCode: String?
    var displayRepresentation: DisplayRepresentation { shown(title, artistName) }

    init(_ a: Album) {
        id = a.id.rawValue
        title = a.title
        artistName = a.artistName
        artists = []
        universalProductCode = a.upc
    }

    struct LivAlbumQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivAlbumEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .album(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivAlbumEntity] {
            guard !identifiers.isEmpty else { return [] }
            return try await MusicCatalogResourceRequest<Album>(matching: \.id, memberOf: identifiers.map { MusicItemID($0) }).response().items.map { LivAlbumEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.song)
struct LivSongEntity {
    static let defaultQuery = LivSongQuery()
    let id: String
    var title: String
    var artistName: String
    var composerName: String?
    var albumTitle: String?
    var artists: [LivArtistEntity]
    var album: LivAlbumEntity?
    var composers: [LivArtistEntity]
    var internationalStandardRecordingCode: String?
    var displayRepresentation: DisplayRepresentation { shown(title, artistName) }

    init(_ s: Song) {
        id = s.id.rawValue
        title = s.title
        artistName = s.artistName
        composerName = s.composerName
        albumTitle = s.albumTitle
        artists = []
        album = nil
        composers = []
        internationalStandardRecordingCode = s.isrc
    }

    struct LivSongQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivSongEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .song(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivSongEntity] {
            guard !identifiers.isEmpty else { return [] }
            return try await MusicCatalogResourceRequest<Song>(matching: \.id, memberOf: identifiers.map { MusicItemID($0) }).response().items.map { LivSongEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@UnionValue
enum LivPlaylistOwner {
    case person(IntentPerson)
    case name(String)
}

// A playlist saved in Liv ("liv:<id>"), one on Apple Music (its id), or — for a
// plain "play" — what Liv would resume (resumeId, named for the thing itself).
@available(iOS 27.0, *)
@AppEntity(schema: .audio.playlist)
struct LivPlaylistEntity {
    static let defaultQuery = LivPlaylistQuery()
    static let resumeId = "liv-resume"
    let id: String
    var title: String
    var owner: LivPlaylistOwner?
    var createdByMe: Bool?
    var curatedForMe: Bool?
    var displayRepresentation: DisplayRepresentation { shown(title) }

    init(id: String, title: String, mine: Bool) {
        self.id = id
        self.title = title
        owner = nil
        createdByMe = mine
        curatedForMe = nil
    }

    static var resume: LivPlaylistEntity {
        let title = LivSiriLibrary.text((try? LivSiriLibrary.load())?.resume, "title")
        return LivPlaylistEntity(id: resumeId, title: title.isEmpty ? "Liv" : title, mine: true)
    }

    struct LivPlaylistQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivPlaylistEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .playlist(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivPlaylistEntity] {
            var out: [LivPlaylistEntity] = []
            for id in identifiers {
                if id == resumeId { out.append(.resume); continue }
                if id.hasPrefix("liv:") {
                    if let p = (try? LivSiriLibrary.load())?.playlists.first(where: { "liv:" + LivSiriLibrary.text($0, "id") == id }) {
                        out.append(LivPlaylistEntity(id: id, title: LivSiriLibrary.text(p, "name"), mine: true))
                    }
                    continue
                }
                if let p = try await MusicCatalogResourceRequest<Playlist>(matching: \.id, equalTo: MusicItemID(id)).response().items.first {
                    out.append(LivPlaylistEntity(id: id, title: p.name, mine: false))
                }
            }
            return out
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.podcastShow)
struct LivPodcastShowEntity {
    static let defaultQuery = LivPodcastShowQuery()
    let id: String
    var title: String
    var showDescription: String?
    var displayRepresentation: DisplayRepresentation { shown(title) }

    init(_ s: JSObject) {
        id = LivSiriLibrary.text(s, "id")
        title = LivSiriLibrary.text(s, "title")
        showDescription = nil
    }

    struct LivPodcastShowQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivPodcastShowEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .podcastShow(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivPodcastShowEntity] {
            try LivSiriLibrary.load().shows.filter { identifiers.contains(LivSiriLibrary.text($0, "id")) }.map { LivPodcastShowEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.podcastEpisode)
struct LivPodcastEpisodeEntity {
    static let defaultQuery = LivPodcastEpisodeQuery()
    let id: String
    var title: String
    var showName: String?
    var show: LivPodcastShowEntity?
    var releaseDate: Date?
    var duration: Double?
    var displayRepresentation: DisplayRepresentation { shown(title, showName ?? "") }

    init(_ e: JSObject, show s: JSObject) {
        id = LivSiriLibrary.text(e, "id")
        title = LivSiriLibrary.text(e, "title")
        showName = LivSiriLibrary.text(s, "title")
        show = LivPodcastShowEntity(s)
        releaseDate = nil
        duration = nil
    }

    struct LivPodcastEpisodeQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivPodcastEpisodeEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .podcastEpisode(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivPodcastEpisodeEntity] {
            let lib = try LivSiriLibrary.load()
            return identifiers.compactMap { lib.episode($0) }.map { LivPodcastEpisodeEntity($0.episode, show: $0.show) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.liveRadioStation)
struct LivRadioStationEntity {
    static let defaultQuery = LivRadioStationQuery()
    let id: String
    var title: String
    var providerName: String?
    var displayRepresentation: DisplayRepresentation { shown(title, providerName ?? "") }

    init(_ s: JSObject) {
        id = LivSiriLibrary.text(s, "id")
        title = LivSiriLibrary.text(s, "title")
        providerName = LivSiriLibrary.text(s, "subtitle")
    }

    struct LivRadioStationQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivRadioStationEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .liveRadioStation(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivRadioStationEntity] {
            try LivSiriLibrary.load().stations.filter { identifiers.contains(LivSiriLibrary.text($0, "id")) }.map { LivRadioStationEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.audiobook)
struct LivAudiobookEntity {
    static let defaultQuery = LivAudiobookQuery()
    let id: String
    var title: String?
    var author: String?
    var genre: String?
    var narrator: String?
    var publisher: String?
    var seriesTitle: String?
    var releaseDate: Date?
    var purchaseDate: Date?
    var displayRepresentation: DisplayRepresentation { shown(title ?? "Audiobook", author ?? "") }

    init(_ b: JSObject) {
        id = LivSiriLibrary.text(b, "id")
        title = LivSiriLibrary.text(b, "title")
        author = LivSiriLibrary.text(b, "author")
        genre = nil
        narrator = LivSiriLibrary.text(b, "narrator")
        publisher = nil
        seriesTitle = nil
        releaseDate = nil
        purchaseDate = nil
    }

    struct LivAudiobookQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivAudiobookEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .audiobook(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivAudiobookEntity] {
            try LivSiriLibrary.load().books.filter { identifiers.contains(LivSiriLibrary.text($0, "id")) }.map { LivAudiobookEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.ambientSound)
struct LivAmbientSoundEntity {
    static let defaultQuery = LivAmbientSoundQuery()
    let id: String
    var title: String
    var displayRepresentation: DisplayRepresentation { shown(title, "Ambient") }

    init(_ a: JSObject) {
        id = LivSiriLibrary.text(a, "id")
        title = LivSiriLibrary.text(a, "name")
    }

    struct LivAmbientSoundQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivAmbientSoundEntity] {
            try await LivAudioQuery().search(string).compactMap { if case .ambientSound(let e) = $0 { return e } else { return nil } }
        }
        func entities(for identifiers: [String]) async throws -> [LivAmbientSoundEntity] {
            try LivSiriLibrary.load().ambient.filter { identifiers.contains(LivSiriLibrary.text($0, "id")) }.map { LivAmbientSoundEntity($0) }
        }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .audio.warmupAudioQueueResult)
struct LivWarmupResult {
    static let defaultQuery = LivWarmupResultQuery()
    let id: String
    var displayRepresentation: DisplayRepresentation { shown("Liv") }

    init(id: String) { self.id = id }

    struct LivWarmupResultQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivWarmupResult] { [] }
        func entities(for identifiers: [String]) async throws -> [LivWarmupResult] { [] }
    }
}

@available(iOS 27.0, *)
@AppEnum(schema: .audio.playbackAttributes)
enum LivPlaybackAttributes: String {
    case shuffle
    case `repeat`
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.shuffle: "Shuffle", .`repeat`: "Repeat"]
}

@available(iOS 27.0, *)
@AppEnum(schema: .audio.queueInsertionLocation)
enum LivQueueLocation: String {
    case next
    case tail
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.next: "Play Next", .tail: "Play Last"]
}

@available(iOS 27.0, *)
@UnionValue
enum LivAudioItem {
    case song(LivSongEntity)
    case album(LivAlbumEntity)
    case artist(LivArtistEntity)
    case playlist(LivPlaylistEntity)
    case liveRadioStation(LivRadioStationEntity)
    case podcastShow(LivPodcastShowEntity)
    case podcastEpisode(LivPodcastEpisodeEntity)
    case audiobook(LivAudiobookEntity)
    case ambientSound(LivAmbientSoundEntity)
}

// MARK: - Finding what was asked for

@available(iOS 27.0, *)
struct LivAudioQuery: IntentValueQuery {
    func values(for input: AudioSearch) async throws -> [LivAudioItem] {
        switch input.criteria {
        case .searchQuery(let query): return try await search(query)
        case .unspecified: return [.playlist(.resume)]
        case .url: return []
        @unknown default: return []
        }
    }

    func search(_ raw: String) async throws -> [LivAudioItem] {
        if LivSiriMatch.isPlainPlay(raw) { return [.playlist(.resume)] }
        let asked = LivSiriMatch.parse(raw)
        var found: [(Double, LivAudioItem)] = []
        func add(_ name: Double, _ weight: Double, _ bonus: Double, _ item: LivAudioItem) {
            guard name > 0 else { return }
            let s = name * weight + bonus
            if s >= 0.3 { found.append((s, item)) }
        }
        let yours = 0.2 // Listen's "already yours" nudge plus being its own source's first answer
        if let lib = try? LivSiriLibrary.load() {
            let text = LivSiriLibrary.text
            for show in lib.shows {
                let title = text(show, "title")
                if asked.kinds.contains(.show) {
                    let name = LivSiriMatch.score(asked.text, title)
                    if asked.latest, let e = lib.episode(text(show, "latest")) { add(name, 1, yours, .podcastEpisode(LivPodcastEpisodeEntity(e.episode, show: show))) }
                    else { add(name, 1, yours, .podcastShow(LivPodcastShowEntity(show))) }
                }
                if asked.kinds.contains(.episode) {
                    for e in LivSiriLibrary.list(show, "episodes") {
                        add(LivSiriMatch.score(asked.text, text(e, "title"), by: title), 0.75, 0.1, .podcastEpisode(LivPodcastEpisodeEntity(e, show: show)))
                    }
                }
            }
            if asked.kinds.contains(.station) {
                for s in lib.stations { add(LivSiriMatch.score(asked.text, text(s, "title")), 0.95, yours, .liveRadioStation(LivRadioStationEntity(s))) }
            }
            if asked.kinds.contains(.book) {
                for b in lib.books { add(LivSiriMatch.score(asked.text, text(b, "title"), by: text(b, "author")), 0.88, yours, .audiobook(LivAudiobookEntity(b))) }
            }
            if asked.kinds.contains(.ambient) {
                // "Rain sounds" means Ambient's Rain; plain "rain" competes with songs of that name.
                let bare = asked.text.replacingOccurrences(of: "\\s+(sounds?|noises?)$", with: "", options: [.regularExpression, .caseInsensitive])
                for a in lib.ambient {
                    let plain = LivSiriMatch.score(asked.text, text(a, "name")), named = bare == asked.text ? 0 : LivSiriMatch.score(bare, text(a, "name"))
                    add(max(plain, named), 0.85, named == 1 ? 0.5 : 0.1, .ambientSound(LivAmbientSoundEntity(a)))
                }
            }
            if asked.kinds.contains(.music) {
                for p in lib.playlists { add(LivSiriMatch.score(asked.text, text(p, "name")), 0.8, yours, .playlist(LivPlaylistEntity(id: "liv:" + text(p, "id"), title: text(p, "name"), mine: true))) }
            }
        }
        if asked.kinds.contains(.music), MusicAuthorization.currentStatus == .authorized {
            var request = MusicCatalogSearchRequest(term: asked.text.replacingOccurrences(of: " by ", with: " ", options: .caseInsensitive), types: [Song.self, Album.self, Artist.self, Playlist.self])
            request.limit = 5
            request.includeTopResults = true
            // Offline or a slow Apple Music must not hide a podcast that matched.
            if let r = try? await request.response() {
                let q = asked.text
                let top = r.topResults.first
                let place = { (i: Int) -> Double in i < 3 ? [0.1, 0.06, 0.03][i] : 0 }
                for (i, x) in r.artists.enumerated() {
                    var isTop = false
                    if case .artist(let t)? = top { isTop = t.id == x.id }
                    add(LivSiriMatch.score(q, x.name), 1, place(i) + (isTop ? 0.08 : 0), .artist(LivArtistEntity(x)))
                }
                for (i, x) in r.songs.enumerated() {
                    var isTop = false
                    if case .song(let t)? = top { isTop = t.id == x.id }
                    add(LivSiriMatch.score(q, x.title, by: x.artistName), 0.85, place(i) + (isTop ? 0.08 : 0), .song(LivSongEntity(x)))
                }
                for (i, x) in r.albums.enumerated() {
                    var isTop = false
                    if case .album(let t)? = top { isTop = t.id == x.id }
                    add(LivSiriMatch.score(q, x.title, by: x.artistName), 0.85, place(i) + (isTop ? 0.08 : 0), .album(LivAlbumEntity(x)))
                }
                for (i, x) in r.playlists.enumerated() {
                    add(LivSiriMatch.score(q, x.name), 0.7, place(i), .playlist(LivPlaylistEntity(id: x.id.rawValue, title: x.name, mine: false)))
                }
                // "Play energetic music" matches no name: take Apple's own first answer.
                if found.isEmpty {
                    if let p = r.playlists.first { found.append((0.3, .playlist(LivPlaylistEntity(id: p.id.rawValue, title: p.name, mine: false)))) }
                    else if let s = r.songs.first { found.append((0.3, .song(LivSongEntity(s)))) }
                }
            }
        }
        return found.sorted { $0.0 > $1.0 }.prefix(5).map { $0.1 }
    }
}

// MARK: - Play

@available(iOS 27.0, *)
@AppIntent(schema: .audio.playAudio)
struct LivPlayAudioIntent: AudioStartingIntent {
    var audioEntity: LivAudioItem
    var playbackAttributes: Set<LivPlaybackAttributes>
    var warmupAudioQueueResult: LivWarmupResult?
    var queueLocation: LivQueueLocation?

    @MainActor
    func perform() async throws -> some IntentResult {
        if queueLocation != nil { throw LivSiriError("Liv can't add to its queue from Siri yet. You can ask it to play that now.") }
        let shuffle = playbackAttributes.contains(.shuffle)
        let text = LivSiriLibrary.text
        switch audioEntity {
        case .song(let e):
            try LivSiriPlayer.needAppleMusic()
            let r = try await MusicCatalogResourceRequest<Song>(matching: \.id, equalTo: MusicItemID(e.id)).response()
            try await LivSiriPlayer.play(songs: Array(r.items))
        case .album(let e):
            try LivSiriPlayer.needAppleMusic()
            guard let a = try await MusicCatalogResourceRequest<Album>(matching: \.id, equalTo: MusicItemID(e.id)).response().items.first else { throw LivSiriError.cantPlay }
            try await LivSiriPlayer.play(songs: LivSiriPlayer.songs(in: try await a.with([.tracks]).tracks), shuffle: shuffle)
        case .artist(let e):
            try LivSiriPlayer.needAppleMusic()
            guard let a = try await MusicCatalogResourceRequest<Artist>(matching: \.id, equalTo: MusicItemID(e.id)).response().items.first else { throw LivSiriError.cantPlay }
            try await LivSiriPlayer.play(songs: Array(try await a.with([.topSongs]).topSongs ?? []), shuffle: shuffle)
        case .playlist(let e):
            if e.id == LivPlaylistEntity.resumeId { try await LivSiriPlayer.resume(); break }
            if e.id.hasPrefix("liv:") {
                guard let p = try LivSiriLibrary.load().playlists.first(where: { "liv:" + text($0, "id") == e.id }) else { throw LivSiriError.cantPlay }
                var specs = LivSiriLibrary.list(p, "songs")
                if shuffle { specs.shuffle() }
                try await LivSiriPlayer.play(songs: try await LivSiriPlayer.songs(for: specs))
                break
            }
            try LivSiriPlayer.needAppleMusic()
            guard let p = try await MusicCatalogResourceRequest<Playlist>(matching: \.id, equalTo: MusicItemID(e.id)).response().items.first else { throw LivSiriError.cantPlay }
            try await LivSiriPlayer.play(songs: LivSiriPlayer.songs(in: try await p.with([.tracks]).tracks), shuffle: shuffle)
        case .liveRadioStation(let e):
            let lib = try LivSiriLibrary.load()
            guard let s = lib.stations.first(where: { text($0, "id") == e.id }) else { throw LivSiriError.cantPlay }
            try LivSiriPlayer.play([s], from: lib)
        case .podcastShow(let e):
            let lib = try LivSiriLibrary.load()
            guard let show = lib.shows.first(where: { text($0, "id") == e.id }), let next = lib.episode(text(show, "next")) else { throw LivSiriError.cantPlay }
            try LivSiriPlayer.play([next.episode], from: lib)
        case .podcastEpisode(let e):
            let lib = try LivSiriLibrary.load()
            guard let found = lib.episode(e.id) else { throw LivSiriError.cantPlay }
            try LivSiriPlayer.play([found.episode], from: lib)
        case .audiobook(let e):
            let lib = try LivSiriLibrary.load()
            guard let b = lib.books.first(where: { text($0, "id") == e.id }) else { throw LivSiriError.cantPlay }
            try LivSiriPlayer.play(LivSiriLibrary.list(b, "items"), from: lib)
        case .ambientSound(let e):
            guard let a = try LivSiriLibrary.load().ambient.first(where: { text($0, "id") == e.id }), let layer = a["layer"] as? JSObject,
                  LivAmbientPlugin.shared.siriPlay(layer, label: "Ambient · " + text(a, "name")) else {
                throw LivSiriError("Play that sound in Liv once first, so it's saved on this iPhone.")
            }
        }
        return .result()
    }
}

struct LivResumeIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Resume Listen"
    static let description = IntentDescription("Carries on with what you were last listening to in Liv, or starts your queue.")

    @MainActor
    func perform() async throws -> some IntentResult {
        try await LivSiriPlayer.resume()
        return .result()
    }
}

// MARK: - Adding things

private enum LivSiriDates {
    static func string(_ d: Date, _ format: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = format
        return f.string(from: d)
    }
    static func day(_ d: Date) -> String { string(d, "yyyy-MM-dd") }
    static func time(_ d: Date) -> String { string(d, "HH:mm") }
}

struct LivGroceriesDialog {
    static func added(_ item: String, sent: Bool) -> IntentDialog {
        sent ? "Added \(item) to the shopping list." : "Added \(item). It'll be on the list when Liv next opens."
    }
}

struct LivAddGroceriesIntent: AppIntent {
    static let title: LocalizedStringResource = "Add to Shopping List"
    static let description = IntentDescription("Adds to the household's shopping list in Liv.")

    @Parameter(title: "Item", requestValueDialog: "What should I add?")
    var item: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let lib = try LivSiriLibrary.load()
        let what = item.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !what.isEmpty else { throw $item.needsValueError("What should I add?") }
        try await requestConfirmation(dialog: "Add \(what) to the household's shopping list?")
        let sent = try await LivSiriSync.add(["id": UUID().uuidString, "type": "grocery", "title": what, "view": "household", "uid": lib.uid])
        return .result(dialog: LivGroceriesDialog.added(what, sent: sent))
    }
}

// Opens a new message in Liv's Mail. Nothing is written or sent from Siri.
struct LivWriteEmailIntent: AppIntent {
    static let title: LocalizedStringResource = "Write an Email"
    static let description = IntentDescription("Opens a new email in Liv.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        if let url = URL(string: "liv-widget://compose") { _ = LivWidgetInbox.receive(url) }
        return .result()
    }
}

// MARK: - Calendar (iOS 27 schemas)

@available(iOS 27.0, *)
@AppEntity(schema: .calendar.calendar)
struct LivCalendarEntity {
    static let defaultQuery = LivCalendarQuery()
    let id: String // the view: personal | household | business
    var title: String
    var displayRepresentation: DisplayRepresentation { shown(title) }

    init(id: String, title: String) { self.id = id; self.title = title }

    static func all() -> [LivCalendarEntity] {
        ((try? LivSiriLibrary.load())?.calendars ?? []).map { LivCalendarEntity(id: LivSiriLibrary.text($0, "id"), title: LivSiriLibrary.text($0, "title")) }
    }

    struct LivCalendarQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivCalendarEntity] { LivCalendarEntity.all().filter { LivSiriMatch.score(string, $0.title) >= 0.5 } }
        func entities(for identifiers: [String]) async throws -> [LivCalendarEntity] { LivCalendarEntity.all().filter { identifiers.contains($0.id) } }
        func suggestedEntities() async throws -> [LivCalendarEntity] { LivCalendarEntity.all() }
        // Personal for someone who has it, else Household.
        func defaultResult() async -> LivCalendarEntity? { LivCalendarEntity.all().first }
    }
}

@available(iOS 27.0, *)
@AppEnum(schema: .calendar.attendeeStatus)
enum LivAttendeeStatus: String {
    case accepted, declined, tentative
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.accepted: "Accepted", .declined: "Declined", .tentative: "Tentative"]
}

@available(iOS 27.0, *)
@AppEnum(schema: .calendar.attendeeType)
enum LivAttendeeType: String {
    case person
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.person: "Person"]
}

@available(iOS 27.0, *)
@AppEnum(schema: .calendar.eventStatus)
enum LivEventStatus: String {
    case confirmed, tentative, cancelled
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.confirmed: "Confirmed", .tentative: "Tentative", .cancelled: "Cancelled"]
}

@available(iOS 27.0, *)
@AppEntity(schema: .calendar.attendee)
struct LivAttendeeEntity {
    static let defaultQuery = LivAttendeeQuery()
    let id: String
    var person: IntentPerson
    var status: LivAttendeeStatus?
    var isAttendanceOptional: Bool
    var type: LivAttendeeType?
    var displayRepresentation: DisplayRepresentation { shown("Guest") }

    init(id: String, person: IntentPerson) {
        self.id = id
        self.person = person
        status = nil
        isAttendanceOptional = false
        type = nil
    }

    struct LivAttendeeQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivAttendeeEntity] { [] }
        func entities(for identifiers: [String]) async throws -> [LivAttendeeEntity] { [] }
    }
}

@available(iOS 27.0, *)
@UnionValue
enum LivEventLocation {
    case place(GeoToolbox.PlaceDescriptor)
    case address(String)
}

@available(iOS 27.0, *)
@UnionValue
enum LivEventAlarm {
    case duration(Duration)
    case date(Date)
}

@available(iOS 27.0, *)
@AppEntity(schema: .calendar.event)
struct LivEventEntity {
    static let defaultQuery = LivEventQuery()
    let id: String
    var calendar: LivCalendarEntity
    var title: String
    var startDate: Date
    var endDate: Date
    var isAllDay: Bool
    var recurrence: Calendar.RecurrenceRule?
    var note: AttributedString?
    var travelTime: Duration?
    var location: LivEventLocation?
    var virtualLocation: URL?
    var status: LivEventStatus?
    var alarms: [LivEventAlarm]
    var organizers: [IntentPerson]
    var attendees: [LivAttendeeEntity]
    var displayRepresentation: DisplayRepresentation { shown(title, calendar.title) }

    init(id: String, calendar: LivCalendarEntity, title: String, startDate: Date, endDate: Date, isAllDay: Bool) {
        self.id = id
        self.calendar = calendar
        self.title = title
        self.startDate = startDate
        self.endDate = endDate
        self.isAllDay = isAllDay
        recurrence = nil
        note = nil
        travelTime = nil
        location = nil
        virtualLocation = nil
        status = nil
        alarms = []
        organizers = []
        attendees = []
    }

    struct LivEventQuery: EntityQuery {
        // Siri only adds events here; it isn't given the calendar to read.
        func entities(for identifiers: [String]) async throws -> [LivEventEntity] { [] }
    }
}

@available(iOS 27.0, *)
@AppIntent(schema: .calendar.createEvent)
struct LivCreateEventIntent {
    var title: String
    var startDate: Date
    var endDate: Date?
    var location: LivEventLocation?
    var calendar: LivCalendarEntity
    var isAllDay: Bool
    var recurrence: Calendar.RecurrenceRule?
    var attendees: [LivAttendeeEntity]
    var note: AttributedString?

    func perform() async throws -> some ReturnsValue<LivEventEntity> {
        let lib = try LivSiriLibrary.load()
        // Say no rather than quietly drop half of what was asked.
        if recurrence != nil { throw LivSiriError("Liv can't add a repeating event from Siri yet. Add it in Liv's Calendar.") }
        if !attendees.isEmpty { throw LivSiriError("Liv can't invite people from Siri. Try it without guests.") }
        if calendar.id == "household" {
            try await requestConfirmation(dialog: "Add \(title) to the household calendar?")
        }
        let end = endDate ?? (isAllDay ? startDate : startDate.addingTimeInterval(3600))
        var place = ""
        switch location {
        case .address(let a)?: place = a
        case .place(let p)?: place = p.commonName ?? p.address ?? ""
        case nil: break
        }
        let id = UUID().uuidString
        var entry: [String: Any] = [
            "id": id, "type": "event", "title": title, "view": calendar.id, "uid": lib.uid,
            "date": LivSiriDates.day(startDate), "endDate": LivSiriDates.day(end),
            "location": place, "notes": note.map { String($0.characters) } ?? ""
        ]
        if !isAllDay {
            entry["startTime"] = LivSiriDates.time(startDate)
            entry["endTime"] = LivSiriDates.time(end)
        }
        _ = try await LivSiriSync.add(entry)
        return .result(value: LivEventEntity(id: id, calendar: calendar, title: title, startDate: startDate, endDate: end, isAllDay: isAllDay))
    }
}

// MARK: - Tasks (iOS 27 reminders schemas)

@available(iOS 27.0, *)
@AppEnum(schema: .reminders.listType)
enum LivTaskListType: String {
    case standard
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.standard: "Standard"]
}

@available(iOS 27.0, *)
@AppEnum(schema: .reminders.locationTriggerEvent)
enum LivTaskLocationEvent: String {
    case arrive, depart
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.arrive: "Arrive", .depart: "Depart"]
}

@available(iOS 27.0, *)
@AppEntity(schema: .reminders.list)
struct LivTaskListEntity {
    static let defaultQuery = LivTaskListQuery()
    let id: String // the view: personal | household
    var name: String
    var type: LivTaskListType
    var displayRepresentation: DisplayRepresentation { shown(name) }

    init(id: String, name: String) {
        self.id = id
        self.name = name
        type = .standard
    }

    static func all() -> [LivTaskListEntity] {
        LivCalendarEntity.all().filter { $0.id != "business" }.map { LivTaskListEntity(id: $0.id, name: "\($0.title) Tasks") }
    }

    struct LivTaskListQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivTaskListEntity] { LivTaskListEntity.all().filter { LivSiriMatch.score(string, $0.name) >= 0.5 } }
        func entities(for identifiers: [String]) async throws -> [LivTaskListEntity] { LivTaskListEntity.all().filter { identifiers.contains($0.id) } }
        func suggestedEntities() async throws -> [LivTaskListEntity] { LivTaskListEntity.all() }
        func defaultResult() async -> LivTaskListEntity? { LivTaskListEntity.all().first }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .reminders.section)
struct LivTaskSectionEntity {
    static let defaultQuery = LivTaskSectionQuery()
    let id: String
    var name: String
    var list: LivTaskListEntity
    var displayRepresentation: DisplayRepresentation { shown(name) }

    init(id: String, name: String, list: LivTaskListEntity) {
        self.id = id
        self.name = name
        self.list = list
    }

    struct LivTaskSectionQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivTaskSectionEntity] { [] }
        func entities(for identifiers: [String]) async throws -> [LivTaskSectionEntity] { [] }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .reminders.locationTrigger)
struct LivTaskLocationEntity {
    static let defaultQuery = LivTaskLocationQuery()
    let id: String
    var place: GeoToolbox.PlaceDescriptor
    var event: LivTaskLocationEvent
    var displayRepresentation: DisplayRepresentation { shown("Place") }

    init(id: String, place: GeoToolbox.PlaceDescriptor, event: LivTaskLocationEvent) {
        self.id = id
        self.place = place
        self.event = event
    }

    struct LivTaskLocationQuery: EntityStringQuery {
        func entities(matching string: String) async throws -> [LivTaskLocationEntity] { [] }
        func entities(for identifiers: [String]) async throws -> [LivTaskLocationEntity] { [] }
    }
}

@available(iOS 27.0, *)
@AppEntity(schema: .reminders.reminder)
struct LivTaskEntity {
    static let defaultQuery = LivTaskQuery()
    let id: String
    var title: String
    var note: AttributedString?
    var tags: Set<String>
    var urls: [URL]
    var dueDate: DateComponents?
    var recurrence: Calendar.RecurrenceRule?
    var isCompleted: Bool
    var isFlagged: Bool?
    var creationDate: Date?
    var completionDate: Date?
    var list: LivTaskListEntity
    var locationTrigger: LivTaskLocationEntity?
    var displayRepresentation: DisplayRepresentation { shown(title, list.name) }

    init(id: String, title: String, dueDate: DateComponents?, list: LivTaskListEntity) {
        self.id = id
        self.title = title
        note = nil
        tags = []
        urls = []
        self.dueDate = dueDate
        recurrence = nil
        isCompleted = false
        isFlagged = nil
        creationDate = Date()
        completionDate = nil
        self.list = list
        locationTrigger = nil
    }

    struct LivTaskQuery: EntityQuery {
        func entities(for identifiers: [String]) async throws -> [LivTaskEntity] { [] }
    }
}

@available(iOS 27.0, *)
@AppIntent(schema: .reminders.createReminder)
struct LivCreateTaskIntent {
    var title: String
    var list: LivTaskListEntity?
    var note: AttributedString?
    var isFlagged: Bool?
    var images: [IntentFile]
    var tags: Set<String>
    var urls: [URL]
    var dueDate: DateComponents?
    var recurrence: Calendar.RecurrenceRule?
    var locationTrigger: LivTaskLocationEntity?
    var section: LivTaskSectionEntity?

    func perform() async throws -> some ReturnsValue<LivTaskEntity> {
        let lib = try LivSiriLibrary.load()
        guard let target = list ?? LivTaskListEntity.all().first else { throw LivSiriError.notReady }
        if recurrence != nil { throw LivSiriError("Liv can't add a repeating task from Siri yet. Add it in Liv's Tasks.") }
        if locationTrigger != nil { throw LivSiriError("Liv's tasks can't remind you at a place.") }
        // Task changes don't ask on the owner's phone (owner, 2026-12-22); shared ones do elsewhere.
        if target.id == "household", (lib.snap["tasksFree"] as? Bool) != true {
            try await requestConfirmation(dialog: "Add the household task \(title)?")
        }
        let id = UUID().uuidString
        let notes = ([note.map { String($0.characters) } ?? ""] + urls.map(\.absoluteString)).filter { !$0.isEmpty }.joined(separator: "\n")
        var entry: [String: Any] = ["id": id, "type": "task", "title": title, "view": target.id, "uid": lib.uid, "notes": notes]
        if let due = dueDate, let date = Calendar.current.date(from: due) {
            entry["date"] = LivSiriDates.day(date)
            if due.hour != nil { entry["startTime"] = LivSiriDates.time(date) }
        }
        _ = try await LivSiriSync.add(entry)
        return .result(value: LivTaskEntity(id: id, title: title, dueDate: dueDate, list: target))
    }
}
