import Foundation

@MainActor
final class DemoBackend: Backend {
    private var onUpdate: (@MainActor (BackendUpdate) -> Void)?
    private var home: HomeSnapshot
    private var spaces: SpacesSnapshot
    private var conversations: [String: Conversation]
    private var runs: [String: Task<Void, Never>] = [:]
    private let presence: MacPresence

    init(now: Date = .now, asleep: Bool = false, empty: Bool = false) {
        presence = MacPresence(
            name: "Studio Mac",
            link: .connected,
            mac: asleep ? .asleep(since: now.addingTimeInterval(-2 * 3600)) : .online
        )
        home = empty ? HomeSnapshot(asks: [], letter: nil, nextLetterAt: nil) : DemoData.home(now: now)
        spaces = empty ? SpacesSnapshot(spaces: [], loose: []) : DemoData.spaces(now: now)
        conversations = DemoData.conversations(now: now)
    }

    func start(onUpdate: @escaping @MainActor (BackendUpdate) -> Void) {
        self.onUpdate = onUpdate
        onUpdate(.presence(presence))
        onUpdate(.home(home))
        onUpdate(.spaces(spaces))
        if presence.isReachable { startRun(in: "finance", steps: DemoData.financeSteps, reply: nil) }
    }

    func shutdown() {}

    func leave() {}

    func refresh() async {
        try? await Task.sleep(for: .milliseconds(350))
        onUpdate?(.home(home))
        onUpdate?(.spaces(spaces))
    }

    func closeConversation(id: String) {}

    func openConversation(id: String) async throws -> Conversation {
        try await Task.sleep(for: .milliseconds(120))
        if let conversation = conversations[id] { return conversation }
        let empty = Conversation(id: id, title: "Chat", spaceId: nil, items: [], live: nil, chats: [])
        conversations[id] = empty
        return empty
    }

    func olderPage(sessionId: String, before: String) async throws -> Conversation {
        try await Task.sleep(for: .milliseconds(400))
        let items: [TranscriptItem] = sessionId == "finance" ? DemoData.financeHistory : []
        return Conversation(id: sessionId, title: "", spaceId: nil, items: items, live: nil, chats: [], before: nil)
    }

    func send(sessionId: String, text: String, photos: [Photo], replyTo: ReplyTarget?, clientId: String) async throws {
        try requireMac()
        try await Task.sleep(for: .milliseconds(250))
        let quote = replyTo.map { Quote(fromArden: $0.fromArden, text: String(MessageActions.plain($0.content).prefix(120))) }
        mutate(sessionId) { $0.items.append(.user(id: clientId, text: text, photos: photos.count, quote: quote)) }
        if conversations[sessionId]?.live == nil {
            startRun(
                in: sessionId,
                steps: ["Reading your message", "Checking the Space's notes", "Writing a reply"],
                reply: "Done. I've noted that in the Space and will pick it up in the next step.\n\n- **Saved** to the Space's notes\n- **Next:** I'll check back after the review and tell you what changed."
            )
        }
    }

    func turnSteps(sessionId: String, turnId: String) async throws -> TurnSteps {
        try await Task.sleep(for: .milliseconds(150))
        return TurnSteps(turnId: turnId, steps: [
            .tool(id: "s1", title: "Searched email", detail: "\"Q3 numbers\" from Maya", state: .done, seconds: 4),
            .tool(id: "s2", title: "Read sales-q3.xlsx", detail: "~/Finance/sales-q3.xlsx", state: .done, seconds: 2),
            .note(id: "s3", text: "Renewals look like most of the growth; checking ad spend next."),
            .tool(id: "s4", title: "Read marketing-spend.csv", detail: "~/Finance/marketing-spend.csv", state: .done, seconds: 1),
            .tool(id: "s5", title: "Read board-notes.md", detail: "~/Finance/board-notes.md", state: .failed, seconds: nil),
        ])
    }

    func openSpace(id: String) async throws -> String {
        spaces.spaces.first { $0.id == id }?.conversationId ?? id
    }

    func answer(questionId: String, text: String, optionId: String?, optionIds: [String]?, clientId: String) async throws {
        try requireMac()
        try await Task.sleep(for: .milliseconds(400))
        guard let ask = home.asks.first(where: { $0.id == questionId }) else { return }
        home.asks.removeAll { $0.id == questionId }
        mutate(ask.sessionId) { $0.items.append(.user(id: clientId, text: text)) }
        setSpaceState(sessionId: ask.sessionId, .working)
        onUpdate?(.home(home))
        startRun(
            in: ask.sessionId,
            steps: ["Holding the \(text) flight"],
            reply: "Held \(text). The hold lasts 24 hours."
        )
    }

    func decide(approvalId: String, runId: String, approve: Bool, clientId: String) async throws {
        try requireMac()
        try await Task.sleep(for: .milliseconds(450))
        guard let ask = home.asks.first(where: { $0.id == approvalId }) else { return }
        home.asks.removeAll { $0.id == approvalId }
        onUpdate?(.home(home))
        if approve {
            setSpaceState(sessionId: ask.sessionId, .working)
            startRun(in: ask.sessionId, steps: ["Pushing the new prices"], reply: "The new prices are live.")
        } else {
            setSpaceState(sessionId: ask.sessionId, .quiet)
            mutate(ask.sessionId) { $0.items.append(.reply(id: clientId, markdown: "Okay, I left the prices as they were.")) }
        }
    }

    func stop(sessionId: String, clientId: String) async throws {
        try requireMac()
        try await Task.sleep(for: .milliseconds(700))
        runs[sessionId]?.cancel()
        runs[sessionId] = nil
        mutate(sessionId) {
            $0.live = nil
            $0.items.append(.reply(id: clientId, markdown: "Stopped."))
        }
        setSpaceState(sessionId: sessionId, .quiet)
    }

    func registerPush(token: String, environment: String) async throws {}

    func setKeepAwake(_ on: Bool) async throws {}

    func capture(text: String, target: CaptureTarget, photos: [Photo], clientId: String) async throws {
        try requireMac()
        try await Task.sleep(for: .milliseconds(300))
    }

    func startChat(text: String, spaceId: String?, photos: [Photo], clientId: String) async throws -> String {
        try requireMac()
        try await Task.sleep(for: .milliseconds(300))
        let id = "chat-\(clientId.prefix(8))"
        let title = String(text.prefix(40))
        conversations[id] = Conversation(id: id, title: title, spaceId: spaceId, items: [.user(id: clientId, text: text, photos: photos.count)], live: nil, chats: [])
        if spaceId == nil {
            spaces.loose.insert(LooseChat(id: id, title: title, unread: false, working: false, updatedAt: .now), at: 0)
            onUpdate?(.spaces(spaces))
        }
        startRun(in: id, steps: ["Reading your message", "Writing a reply"], reply: "On it. I'll keep this chat for it.")
        return id
    }


    private func requireMac() throws {
        guard presence.isReachable else { throw BackendError.macUnreachable }
    }

    private func startRun(in sessionId: String, steps: [String], reply: String?) {
        runs[sessionId]?.cancel()
        let started = Date.now
        runs[sessionId] = Task { [weak self] in
            for step in steps {
                self?.mutate(sessionId) { $0.live = LiveRow(text: step, startedAt: started) }
                self?.setSpaceState(sessionId: sessionId, .working)
                try? await Task.sleep(for: .seconds(4))
                if Task.isCancelled { return }
            }
            guard let self, let reply else { return }
            let replyId = UUID().uuidString
            var written = ""
            for word in reply.split(separator: " ", omittingEmptySubsequences: false) {
                written += (written.isEmpty ? "" : " ") + word
                self.onUpdate?(.draft(sessionId: sessionId, messageId: replyId, text: written))
                try? await Task.sleep(for: .milliseconds(90))
                if Task.isCancelled { return }
            }
            let seconds = Int(Date.now.timeIntervalSince(started))
            self.mutate(sessionId) {
                $0.live = nil
                $0.items.append(.work(id: UUID().uuidString, summary: "Worked", seconds: seconds))
                $0.items.append(.reply(id: replyId, markdown: reply))
            }
            self.setSpaceState(sessionId: sessionId, .quiet)
            self.runs[sessionId] = nil
        }
    }

    private func mutate(_ sessionId: String, _ change: (inout Conversation) -> Void) {
        guard var conversation = conversations[sessionId] else { return }
        change(&conversation)
        conversations[sessionId] = conversation
        onUpdate?(.conversation(conversation))
    }

    private func setSpaceState(sessionId: String, _ state: SpaceSummary.State) {
        guard let index = spaces.spaces.firstIndex(where: { $0.conversationId == sessionId }) else { return }
        let space = spaces.spaces[index]
        guard space.state != state else { return }
        spaces.spaces[index] = SpaceSummary(id: space.id, name: space.name, conversationId: space.conversationId, state: state)
        onUpdate?(.spaces(spaces))
    }
}

enum DemoData {
    static let financeSteps = ["Reading the sales sheet", "Drawing the monthly chart", "Adding the chart to the one-pager"]

    static let financeHistory: [TranscriptItem] = (1...6).flatMap { week -> [TranscriptItem] in
        [
            .user(id: "fh\(week)", text: "Week \(week): where did the money go?"),
            .work(id: "fh\(week)", summary: "Read the bank export", seconds: 30 + week),
            .reply(id: "fh\(week)r", markdown: "Week \(week) spent **€\(400 + week * 37)**, mostly on rent and the studio."),
        ]
    }

    static func home(now: Date) -> HomeSnapshot {
        let calendar = Calendar.current
        let eight = calendar.date(bySettingHour: 8, minute: 0, second: 0, of: now) ?? now
        let six = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: now) ?? now
        return HomeSnapshot(
            asks: [
                .question(Question(
                    id: "q-flight", sessionId: "travel", place: "Travel",
                    askedAt: now.addingTimeInterval(-12 * 60),
                    text: "Which flight should I hold?",
                    options: [.init(id: "tap", label: "TAP 08:10 · €212", detail: "Bag included"), .init(id: "ezy", label: "easyJet 13:45 · €164", detail: "Bag costs extra")]
                )),
                .approval(Approval(
                    id: "a-prices", runId: "run-website", sessionId: "website", place: "Website",
                    askedAt: now.addingTimeInterval(-60),
                    title: "Push the new prices to the site?",
                    change: .diff([.init(file: "site/pricing.md", lines: [
                        DiffLine(id: 0, kind: .removed, text: "Personal · $12 a month"),
                        DiffLine(id: 1, kind: .added, text: "Personal · $10 a month"),
                        DiffLine(id: 2, kind: .removed, text: "Team · $30 per seat"),
                        DiffLine(id: 3, kind: .added, text: "Team · $24 per seat"),
                    ])])
                )),
            ],
            letter: Letter(
                paragraphs: [
                    [
                        .init(text: "Maya liked the ", destination: nil),
                        .init(text: "Q3 draft", destination: .session(id: "finance")),
                        .init(text: " and wants the revenue chart by Friday; Arden is adding it now.", destination: nil),
                    ],
                    [
                        .init(text: "The ", destination: nil),
                        .init(text: "Lisbon flights", destination: .session(id: "travel")),
                        .init(text: " are narrowed to two, and the hold lapses at noon. Your dentist moved you to ", destination: nil),
                        .init(text: "Thursday 15:30", destination: .session(id: "health")),
                        .init(text: ".", destination: nil),
                    ],
                ],
                writtenAt: eight
            ),
            nextLetterAt: six
        )
    }

    static func spaces(now: Date) -> SpacesSnapshot {
        SpacesSnapshot(
            spaces: [
                SpaceSummary(id: "d-finance", name: "Finance", conversationId: "finance", state: .working),
                SpaceSummary(id: "d-travel", name: "Travel", conversationId: "travel", state: .asks("Asks which flight to hold")),
                SpaceSummary(id: "d-website", name: "Website", conversationId: "website", state: .asks("Asks to push the new prices")),
                SpaceSummary(id: "d-health", name: "Health", conversationId: "health", state: .quiet),
            ],
            loose: [
                LooseChat(id: "gifts", title: "Gift ideas for Sam", unread: true, working: false, updatedAt: now.addingTimeInterval(-26 * 3600)),
                LooseChat(id: "sourdough", title: "Sourdough timing", unread: false, updatedAt: now.addingTimeInterval(-4 * 86400)),
            ]
        )
    }

    static func conversations(now: Date) -> [String: Conversation] {
        let financeChats = [
            ChatRef(id: "finance-taxes", title: "Estimated taxes for Q4", updatedAt: now.addingTimeInterval(-3 * 86400), working: false),
            ChatRef(id: "finance-subs", title: "Cancel unused subscriptions", updatedAt: now.addingTimeInterval(-6 * 86400), working: false),
            ChatRef(id: "finance-invoice", title: "Invoice for the Berlin job", updatedAt: now.addingTimeInterval(-9 * 86400), working: false),
        ]
        return [
            "finance": Conversation(
                id: "finance", title: "Finance", spaceId: "d-finance",
                items: [
                    .user(id: "f1", text: "Can you pull Q3 into a one-pager for Maya?"),
                    .work(id: "f1", summary: "Read 3 files, searched email", seconds: 134),
                    .reply(id: "f3", markdown: "Q3 revenue was **$412k**, up 18% on Q2.\n\n- **Renewals** brought 71% of new revenue.\n- **Ad spend** rose 40% with flat sign-ups."),
                    .user(id: "f4", text: "Add a monthly revenue chart"),
                ],
                live: LiveRow(text: "Reading the sales sheet", startedAt: now.addingTimeInterval(-38)),
                chats: financeChats,
                before: "finance-page-1"
            ),
            "travel": Conversation(
                id: "travel", title: "Travel", spaceId: "d-travel",
                items: [
                    .user(id: "t1", text: "Find me a flight to Lisbon on the 14th, morning or early afternoon."),
                    .work(id: "t1", summary: "Searched 4 sites", seconds: 96),
                    .reply(id: "t3", markdown: "Two fit your dates: **TAP 08:10** for €212 and **easyJet 13:45** for €164. Which should I hold?"),
                ],
                live: nil, chats: []
            ),
            "website": Conversation(
                id: "website", title: "Website", spaceId: "d-website",
                items: [
                    .user(id: "w1", text: "Drop Personal to $10 and Team to $24 and put it live today."),
                    .work(id: "w1", summary: "Edited pricing.md", seconds: 41),
                    .reply(id: "w3", markdown: "The change is ready. Allow the push to send it."),
                ],
                live: nil, chats: []
            ),
            "health": Conversation(
                id: "health", title: "Health", spaceId: "d-health",
                items: [
                    .sender(id: "h0", row: SenderRow(
                        kind: .automation, name: "Morning check", preview: "Look for anything health-related in today's mail.",
                        body: "Look for anything **health-related** in today's mail, and tell me only if something needs a reply.",
                        failed: false, sessionId: nil, at: now.addingTimeInterval(-5 * 3600)
                    )),
                    .work(id: "h0", summary: "Searched email", seconds: 21),
                    .reply(id: "h0r", markdown: "The clinic wrote to move your appointment. Details are in [Travel](arden://session/travel) since it clashes with the flight, and on [their site](https://example.com/clinic)."),
                    .sent(id: "h0s", sessionId: "travel", title: "Travel"),
                    .user(id: "h1", text: "Move my dentist appointment to later this week."),
                    .work(id: "h1", summary: "Called the clinic's booking page", seconds: 72),
                    .sender(id: "h2", row: SenderRow(
                        kind: .agent, name: "Booker", preview: "Booked **Thursday 15:30**; Friday was full.",
                        body: "Booked **Thursday 15:30**. Friday was full, and Wednesday only had 08:00.",
                        failed: false, sessionId: nil, at: now.addingTimeInterval(-3600)
                    )),
                    .reply(id: "h3", markdown: "You're now booked for **Thursday 15:30**. I added it to the Health task."),
                ],
                live: nil, chats: []
            ),
            "gifts": Conversation(
                id: "gifts", title: "Gift ideas for Sam", spaceId: nil,
                items: [
                    .user(id: "g1", text: "Sam turns 30 next month. Ideas under €100?"),
                    .reply(id: "g2", markdown: """
                    ## Three that fit

                    A few that fit what you've told me about Sam, all **under €100**:

                    | Idea | Price | Why it fits |
                    |:--|--:|:--|
                    | Pottery class for two | €90 | Sam talked about wanting to make something with their hands, and the Saturday class has two seats left this month. |
                    | Pour-over set | €64 | Ships in two days. |
                    | Jazz night tickets | €48 | The Porta quartet plays the 14th, the week of the birthday, and Sam went last year with Maya. |

                    1. **Pottery** is the most *personal* of the three.
                       - Saturdays only
                       - Book a week ahead
                    2. The pour-over set ships in two days.

                    > Sam mentioned wanting "something to do with hands" in July.

                    - [x] Checked Sam's wishlist
                    - [ ] Ask Maya about the date

                    ---

                    The studio's booking code is `CLAY-30`:

                    ```
                    https://claystudio.pt/book?code=CLAY-30
                    ```
                    """),
                ],
                live: nil, chats: []
            ),
            "sourdough": Conversation(
                id: "sourdough", title: "Sourdough timing", spaceId: nil,
                items: [
                    .user(id: "s1", text: "If I feed the starter at 9pm, when do I mix?"),
                    .reply(id: "s2", markdown: "Around **7am**, once it has doubled and smells sweet."),
                ],
                live: nil, chats: []
            ),
        ]
    }
}
