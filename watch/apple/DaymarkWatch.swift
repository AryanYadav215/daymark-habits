import Foundation
import Security
import SwiftUI

@main
struct DaymarkWatchApp: App {
    var body: some Scene {
        WindowGroup { WatchHome() }
    }
}

private struct WatchHome: View {
    @StateObject private var model = WatchModel()
    @Environment(\.scenePhase) private var scene
    @State private var address = ""
    @State private var code = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text("Daymark").font(.headline)
                Text(model.message).font(.caption2).foregroundStyle(.secondary)
                if model.pairing {
                    TextField("HTTPS server", text: $address)
                    TextField("Pairing code", text: $code)
                    Button("Pair watch") {
                        Task { await model.pair(address: address, code: code) }
                    }
                    .disabled(model.busy || address.isEmpty || code.isEmpty)
                } else {
                    Button {
                        model.addWater()
                    } label: {
                        Label("+1 water · \(model.water)", systemImage: "drop")
                    }
                    .tint(.cyan)
                    ForEach(model.habits) { habit in
                        Button {
                            model.setHabit(habit)
                        } label: {
                            Label(habit.name, systemImage: habit.done ? "checkmark.circle.fill" : "circle")
                        }
                    }
                    Button("Sync now") { Task { await model.sync() } }.disabled(model.busy)
                }
            }
            .padding(.horizontal, 5)
        }
        .task { await model.sync() }
        .onChange(of: scene) { _, phase in
            if phase == .active { Task { await model.sync() } }
        }
    }
}

private struct Habit: Codable, Identifiable {
    let id: String
    let name: String
    var done: Bool
}

private struct Snapshot: Codable {
    let water: Int
    let habits: [Habit]
}

private struct Command: Codable {
    let type: String
    let id: String
    let day: String
    var done: Bool? = nil
    var amount: Int? = nil
    var relative: Bool? = nil
}

private struct Edit: Codable {
    var id = UUID().uuidString.lowercased()
    let command: Command
}

private struct WatchCache: Codable {
    var account = ""
    var address = ""
    var day = ""
    var snapshot = Snapshot(water: 0, habits: [])
    var edits: [Edit] = []
}

private struct PairRequest: Encodable { let code: String }
private struct PairReply: Decodable { let account: String; let token: String }
private struct SyncRequest: Encodable { let day: String; let batch: [Edit] }

@MainActor
private final class WatchModel: ObservableObject {
    @Published private var cache: WatchCache
    @Published var message = "Enter the code from Daymark Settings."
    @Published var pairing: Bool
    @Published var busy = false
    private var token: String
    private static let cacheKey = "daymark.watch.cache"
    private static let tokenKey = "daymark.watch.session"
    private let session = URLSession(configuration: .ephemeral, delegate: DenyRedirect(), delegateQueue: nil)

    init() {
        cache = UserDefaults.standard.data(forKey: Self.cacheKey)
            .flatMap { try? JSONDecoder().decode(WatchCache.self, from: $0) } ?? WatchCache()
        token = Self.loadToken()
        pairing = token.isEmpty || cache.address.isEmpty
    }

    private var today: String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: Date())
    }

    var water: Int {
        let saved = cache.day == today ? cache.snapshot.water : 0
        return min(100, saved + cache.edits.filter { $0.command.day == today && $0.command.type == "metric-edit" }.count)
    }

    var habits: [Habit] {
        guard cache.day == today else { return [] }
        return cache.snapshot.habits.map { original in
            var habit = original
            if let latest = cache.edits.last(where: { $0.command.day == today && $0.command.id == habit.id }) {
                habit.done = latest.command.done ?? habit.done
            }
            return habit
        }
    }

    func addWater() {
        enqueue(Command(type: "metric-edit", id: "water", day: today, amount: 1, relative: true))
    }

    func setHabit(_ habit: Habit) {
        enqueue(Command(type: "habit-check", id: habit.id, day: today, done: !habit.done))
    }

    private func enqueue(_ command: Command) {
        cache.edits.append(Edit(command: command))
        save()
        message = "Saved on watch"
        Task { await sync() }
    }

    func pair(address: String, code: String) async {
        guard !busy else { return }
        let trimmed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        var parts = URLComponents(string: trimmed)
        guard parts?.scheme == "https", parts?.host != nil, parts?.user == nil, parts?.password == nil,
              parts?.query == nil, parts?.fragment == nil, ["", "/"].contains(parts?.path ?? "?") else {
            message = "Enter the server’s HTTPS address."
            return
        }
        parts?.path = ""
        guard let origin = parts?.string else { return }
        busy = true
        defer { busy = false }
        do {
            let reply: PairReply = try await request("claim", from: origin, body: PairRequest(code: code))
            let same = cache.account == reply.account && cache.address == origin
            if !same && !cache.edits.isEmpty {
                message = "Sync the previous account’s saved edits first."
                return
            }
            try Self.storeToken(reply.token)
            if !same { cache = WatchCache() }
            cache.address = origin
            cache.account = reply.account
            token = reply.token
            save()
            pairing = false
            message = "Paired"
            Task { await sync() }
        } catch {
            message = error.localizedDescription
        }
    }

    func sync() async {
        guard !pairing, !busy else { return }
        busy = true
        defer { busy = false }
        message = "Syncing…"
        do {
            repeat {
                let day = cache.edits.first?.command.day ?? today
                let batch = Array(cache.edits.prefix(50).prefix { $0.command.day == day })
                let result: Snapshot = try await request("watch", from: cache.address, token: token, body: SyncRequest(day: day, batch: batch))
                cache.edits.removeFirst(batch.count)
                cache.day = day
                cache.snapshot = result
                save()
            } while !cache.edits.isEmpty || cache.day != today
            message = "Synced"
        } catch let failure as WatchFailure where failure.status == 401 {
            pairing = true
            message = "Watch disconnected. Get a new pairing code."
        } catch {
            message = "Offline · edits stay on watch"
        }
    }

    private func save() {
        if let data = try? JSONEncoder().encode(cache) {
            UserDefaults.standard.set(data, forKey: Self.cacheKey)
        }
    }

    private func request<Body: Encodable, Reply: Decodable>(_ endpoint: String, from origin: String, token: String? = nil, body: Body) async throws -> Reply {
        guard let url = URL(string: origin + "/api/v1/" + endpoint), url.scheme == "https" else { throw WatchFailure(status: 400) }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await session.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, status == 200 else {
            throw WatchFailure(status: (response as? HTTPURLResponse)?.statusCode ?? 500)
        }
        return try JSONDecoder().decode(Reply.self, from: data)
    }

    private static var keychainQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: tokenKey, kSecAttrAccount as String: "watch"]
    }

    private static func loadToken() -> String {
        var query = keychainQuery
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    private static func storeToken(_ token: String) throws {
        let value = [kSecValueData as String: Data(token.utf8)]
        let result = SecItemUpdate(keychainQuery as CFDictionary, value as CFDictionary)
        if result == errSecItemNotFound {
            var query = keychainQuery
            query[kSecValueData as String] = Data(token.utf8)
            query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            guard SecItemAdd(query as CFDictionary, nil) == errSecSuccess else { throw WatchFailure(status: 500) }
        } else if result != errSecSuccess {
            throw WatchFailure(status: 500)
        }
    }
}

private struct WatchFailure: LocalizedError {
    let status: Int
    var errorDescription: String? {
        status == 401 ? "Code is invalid or expired." : "The server couldn’t complete this request."
    }
}

private final class DenyRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
