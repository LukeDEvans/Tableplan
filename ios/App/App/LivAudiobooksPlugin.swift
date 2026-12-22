import Foundation
import Capacitor
import AVFoundation
import UIKit
import UniformTypeIdentifiers

// Audiobooks the owner owns as DRM-free files (Libro.fm, Downpour) — AUDIOBOOKS_DESIGN.md §4.
// Exposed as the "LivAudiobooks" plugin (native-bridge.js → nativeAudiobooks()).
//
//   • pick() → { books: [book] } — the Files picker (several files at once). Every
//     M4B / M4A picked becomes its own book (chapter marks read from the file);
//     MP3s picked together become one book, one chapter per file in name order.
//     Rejects "CANCELLED" when the picker is closed.
//   • list() → { books: [book] }
//   • remove({ id }) → {}
//   • takeSharedBooks() → { items } — Libby / Audible links shared to Liv (see below)
//
// book = { id, title, author, narrator, cover (file path or ""), duration,
//          files: [{ url (file://…), name, duration }],
//          chapters: [{ title, start, fileIndex }], addedAt }
//
// Files are copied into Application Support/Audiobooks/<id>/, which the iPhone
// backup includes (owner, 2026-12-10). Paths change when the app's container
// moves, so book.json stores file names only and list() builds the URLs.
// Nothing here is ever uploaded. The audio plays on LivTtsPlugin's player like
// a podcast file (kind "audio" with a file:// URL).
@objc(LivAudiobooksPlugin)
public class LivAudiobooksPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "LivAudiobooksPlugin"
    public let jsName = "LivAudiobooks"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pick", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeSharedBooks", returnType: CAPPluginReturnPromise)
    ]

    private var pending: CAPPluginCall?

    // MARK: Storage

    private static func rootDir() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        let dir = base.appendingPathComponent("Audiobooks", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static func safeId(_ s: String) -> Bool {
        return s.range(of: "^[A-Za-z0-9_-]{4,64}$", options: .regularExpression) != nil
    }

    private static func readBook(_ dir: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent("book.json")),
              var book = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        // Stored names → URLs for this install.
        let files = (book["files"] as? [[String: Any]] ?? []).compactMap { f -> [String: Any]? in
            guard let name = f["name"] as? String, !name.contains("/") else { return nil }
            let url = dir.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: url.path) else { return nil }
            var out = f
            out["url"] = url.absoluteString
            return out
        }
        book["files"] = files
        if let cover = book["coverName"] as? String, !cover.contains("/"),
           FileManager.default.fileExists(atPath: dir.appendingPathComponent(cover).path) {
            book["cover"] = dir.appendingPathComponent(cover).path
        } else {
            book["cover"] = ""
        }
        book.removeValue(forKey: "coverName")
        return files.isEmpty ? nil : book
    }

    private static func allBooks() -> [[String: Any]] {
        guard let root = rootDir(),
              let dirs = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { return [] }
        return dirs.compactMap { readBook($0) }
            .sorted { (($0["addedAt"] as? String) ?? "") > (($1["addedAt"] as? String) ?? "") }
    }

    @objc func list(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .userInitiated).async {
            call.resolve(["books": LivAudiobooksPlugin.allBooks()])
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        guard LivAudiobooksPlugin.safeId(id), let root = LivAudiobooksPlugin.rootDir() else {
            call.reject("Unknown book", "INVALID")
            return
        }
        try? FileManager.default.removeItem(at: root.appendingPathComponent(id, isDirectory: true))
        call.resolve()
    }

    // MARK: Books shared from Libby / Audible

    // Books the share sheet's "Add to Books" left in the shared keychain
    // (ShareTokenStore.bookAddAccount). Read once and removed:
    // { items: [{ at (unix s), link, text, title }] }.
    @objc func takeSharedBooks(_ call: CAPPluginCall) {
        let raw = ShareTokenStore.load(account: ShareTokenStore.bookAddAccount) ?? ""
        if !raw.isEmpty { ShareTokenStore.clear(account: ShareTokenStore.bookAddAccount) }
        let items: [[String: Any]] = raw.split(separator: "\n").compactMap { line in
            let f = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard f.count >= 2, let at = Double(f[0]) else { return nil }
            return ["at": at, "link": f[1], "text": f.count > 2 ? f[2] : "", "title": f.count > 3 ? f[3] : ""]
        }
        call.resolve(["items": items])
    }

    // MARK: Picking

    @objc func pick(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let old = self.pending { old.reject("Replaced by a new pick", "CANCELLED") }
            self.pending = call
            var types: [UTType] = [.mpeg4Audio, .mp3, .audio]
            if let m4b = UTType(filenameExtension: "m4b") { types.insert(m4b, at: 0) }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
            picker.allowsMultipleSelection = true
            picker.delegate = self
            self.bridge?.viewController?.present(picker, animated: true)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pending?.reject("Closed without choosing", "CANCELLED")
        pending = nil
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pending else { return }
        pending = nil
        Task.detached(priority: .userInitiated) {
            do {
                let books = try await LivAudiobooksPlugin.importFiles(urls)
                call.resolve(["books": books])
            } catch {
                call.reject("Couldn't add that audiobook: \(error.localizedDescription)", "IMPORT")
            }
        }
    }

    // Each M4B/M4A is a book; the MP3s (and anything else) together are one book.
    private static func importFiles(_ urls: [URL]) async throws -> [[String: Any]] {
        let single = urls.filter { ["m4b", "m4a"].contains($0.pathExtension.lowercased()) }
        let tracks = urls.filter { !single.contains($0) }
            .sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
        var books: [[String: Any]] = []
        for u in single { books.append(try await makeBook([u])) }
        if !tracks.isEmpty { books.append(try await makeBook(tracks)) }
        return books
    }

    private static func makeBook(_ sources: [URL]) async throws -> [String: Any] {
        guard let root = rootDir() else { throw NSError(domain: "LivAudiobooks", code: 1, userInfo: [NSLocalizedDescriptionKey: "No storage"]) }
        let id = "b" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(20).lowercased()
        let dir = root.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        do {
            var files: [[String: Any]] = []
            var chapters: [[String: Any]] = []
            var title = "", author = "", narrator = ""
            var coverName = ""
            var total = 0.0
            for (i, src) in sources.enumerated() {
                let ext = src.pathExtension.isEmpty ? "mp3" : src.pathExtension.lowercased()
                let name = String(format: "%04d.%@", i + 1, ext)
                let dest = dir.appendingPathComponent(name)
                let scoped = src.startAccessingSecurityScopedResource()
                defer { if scoped { src.stopAccessingSecurityScopedResource() } }
                if FileManager.default.fileExists(atPath: dest.path) { try FileManager.default.removeItem(at: dest) }
                try FileManager.default.copyItem(at: src, to: dest)

                let asset = AVURLAsset(url: dest, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
                let duration = (try? await asset.load(.duration)).map { CMTimeGetSeconds($0) } ?? 0
                let seconds = duration.isFinite ? max(0, duration) : 0
                total += seconds
                let meta = (try? await asset.load(.commonMetadata)) ?? []
                let trackTitle = await string(meta, .commonKeyTitle)
                if i == 0 {
                    // (No `await` on the right of `??`: it's an autoclosure.)
                    let album = await string(meta, .commonKeyAlbumName)
                    let artist = await string(meta, .commonKeyArtist)
                    let writer = await string(meta, .commonKeyAuthor)
                    let creator = await string(meta, .commonKeyCreator)
                    title = (sources.count == 1 ? trackTitle : nil) ?? album ?? trackTitle ?? ""
                    author = artist ?? writer ?? ""
                    narrator = creator ?? ""
                    if let art = await artwork(meta) {
                        coverName = "cover.jpg"
                        try? art.write(to: dir.appendingPathComponent(coverName))
                    }
                }
                // The original file name helps title a chapter when the tags don't.
                files.append(["name": name, "original": src.lastPathComponent, "duration": seconds])
                let marks = await chapterMarks(asset)
                if !marks.isEmpty {
                    for m in marks { chapters.append(["title": m.0, "start": m.1, "fileIndex": i]) }
                } else if sources.count > 1 {
                    chapters.append(["title": trackTitle ?? "", "start": 0, "fileIndex": i])
                }
            }
            if title.isEmpty { title = sources.first.map { $0.deletingPathExtension().lastPathComponent } ?? "Audiobook" }
            let book: [String: Any] = [
                "id": id, "title": title, "author": author, "narrator": narrator,
                "coverName": coverName, "duration": total, "files": files, "chapters": chapters,
                "addedAt": ISO8601DateFormatter().string(from: Date())
            ]
            let data = try JSONSerialization.data(withJSONObject: book)
            try data.write(to: dir.appendingPathComponent("book.json"), options: .atomic)
            guard let out = readBook(dir) else { throw NSError(domain: "LivAudiobooks", code: 2, userInfo: [NSLocalizedDescriptionKey: "No playable audio"]) }
            return out
        } catch {
            try? FileManager.default.removeItem(at: dir)
            throw error
        }
    }

    private static func string(_ items: [AVMetadataItem], _ key: AVMetadataKey) async -> String? {
        guard let item = AVMetadataItem.metadataItems(from: items, withKey: key, keySpace: .common).first,
              let s = try? await item.load(.stringValue) else { return nil }
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    private static func artwork(_ items: [AVMetadataItem]) async -> Data? {
        guard let item = AVMetadataItem.metadataItems(from: items, withKey: AVMetadataKey.commonKeyArtwork, keySpace: .common).first,
              let data = try? await item.load(.dataValue), !data.isEmpty else { return nil }
        // Re-encode as a small JPEG so the page's <img> stays light.
        guard let image = UIImage(data: data) else { return data }
        let side: CGFloat = 600
        let scale = min(1, side / max(image.size.width, image.size.height))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let renderer = UIGraphicsImageRenderer(size: size)
        let small = renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        return small.jpegData(compressionQuality: 0.82) ?? data
    }

    // Chapter marks inside an M4B / M4A: [(title, start seconds)].
    private static func chapterMarks(_ asset: AVURLAsset) async -> [(String, Double)] {
        let langs = Locale.preferredLanguages
        guard let groups = try? await asset.loadChapterMetadataGroups(bestMatchingPreferredLanguages: langs), !groups.isEmpty else { return [] }
        var out: [(String, Double)] = []
        for (i, g) in groups.enumerated() {
            let start = CMTimeGetSeconds(g.timeRange.start)
            var title = ""
            if let item = AVMetadataItem.metadataItems(from: g.items, withKey: AVMetadataKey.commonKeyTitle, keySpace: .common).first,
               let loaded = try? await item.load(.stringValue) {
                title = loaded.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            out.append((title.isEmpty ? "Chapter \(i + 1)" : title, start.isFinite ? max(0, start) : 0))
        }
        return out
    }
}
