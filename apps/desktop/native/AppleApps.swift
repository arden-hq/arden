import Contacts
import EventKit
import Foundation

// arden-apple: the Calendar, Reminders and Contacts apps on this Mac, for Arden's engine.
// The engine's mac_* tools run it with an argument list and read the JSON it prints on stdout.
// A fault prints {"error", "message"} on stderr and exits 1; the message says what to do next.
// macOS asks the owner for each app on first use, and names the app that started the engine:
// Arden, whose permission text is in package.json (`extendInfo`). A terminal that starts the
// development build is named instead.

let VERSION = "1"

let USAGE = """
arden-apple \(VERSION): Calendar, Reminders and Contacts on this Mac, as JSON.

  arden-apple status
  arden-apple calendar list
  arden-apple calendar events [--from WHEN] [--to WHEN] [--calendar ID]... [--query TEXT] [--limit N]
  arden-apple calendar get ID
  arden-apple calendar create --title TEXT --start WHEN [--end WHEN] [--all-day] [--calendar ID]
                              [--location TEXT] [--notes TEXT] [--url URL] [--repeat RULE] [--alert MINUTES]
  arden-apple calendar update ID [--title --start --end --location --notes --url --calendar] [--span this|future]
  arden-apple calendar delete ID [--span this|future]
  arden-apple reminders lists
  arden-apple reminders list [--list ID] [--completed] [--due-before WHEN] [--query TEXT] [--limit N]
  arden-apple reminders get ID
  arden-apple reminders create --title TEXT [--due WHEN] [--list ID] [--notes TEXT] [--priority LEVEL]
                               [--url URL] [--repeat RULE]
  arden-apple reminders update ID [--title --due --list --notes --priority --url]
  arden-apple reminders complete ID [--undo]
  arden-apple reminders delete ID
  arden-apple contacts search QUERY [--limit N]
  arden-apple contacts get ID

WHEN is 2026-11-18 (a day), 2026-11-18T09:30 (this Mac's time zone) or 2026-11-18T09:30:00+01:00.
RULE is daily, weekly, monthly or yearly. LEVEL is none, low, medium or high.
An empty value clears a field on update: --location "" or --due "".
"""

struct Failure: Error {
  let code: String
  let message: String
}

func emit(_ value: Any) {
  let data = try! JSONSerialization.data(
    withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

// MARK: Arguments

struct Arguments {
  var positional: [String] = []
  var options: [String: [String]] = [:]
  var flags: Set<String> = []

  static let switches: Set<String> = ["all-day", "completed", "undo"]

  init(_ tokens: [String]) throws {
    var index = 0
    while index < tokens.count {
      let token = tokens[index]
      index += 1
      guard token.hasPrefix("--"), token.count > 2 else {
        positional.append(token)
        continue
      }
      var name = String(token.dropFirst(2))
      if let equals = name.firstIndex(of: "=") {
        let value = String(name[name.index(after: equals)...])
        name = String(name[..<equals])
        guard !Arguments.switches.contains(name) else {
          throw Failure(code: "usage", message: "--\(name) takes no value.")
        }
        options[name, default: []].append(value)
      } else if Arguments.switches.contains(name) {
        flags.insert(name)
      } else {
        guard index < tokens.count else {
          throw Failure(code: "usage", message: "--\(name) needs a value.")
        }
        options[name, default: []].append(tokens[index])
        index += 1
      }
    }
  }

  func value(_ name: String) -> String? { options[name]?.last }

  func required(_ name: String) throws -> String {
    guard let value = value(name), !value.isEmpty else {
      throw Failure(code: "usage", message: "--\(name) is required.")
    }
    return value
  }

  func subject(_ what: String) throws -> String {
    guard positional.count == 3, !positional[2].isEmpty else {
      throw Failure(code: "usage", message: "Give one \(what) after the command, in quotes.")
    }
    return positional[2]
  }

  func limit(default fallback: Int, most: Int) throws -> Int {
    guard let text = value("limit") else { return fallback }
    guard let number = Int(text), number >= 1, number <= most else {
      throw Failure(code: "usage", message: "--limit is a whole number from 1 to \(most).")
    }
    return number
  }

  func allow(_ names: [String]) throws {
    let given = Set(options.keys).union(flags)
    if let unknown = given.subtracting(names).sorted().first {
      let list = names.isEmpty ? "none" : names.map { "--\($0)" }.joined(separator: ", ")
      throw Failure(
        code: "usage", message: "This command does not take --\(unknown). It takes: \(list).")
    }
  }
}

// MARK: Dates

struct Moment {
  let date: Date
  let dayOnly: Bool
}

let calendar = Calendar.current

func localFormatter(_ format: String) -> DateFormatter {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.timeZone = .current
  formatter.dateFormat = format
  return formatter
}

func parseMoment(_ text: String, option: String) throws -> Moment {
  let fault = Failure(
    code: "usage",
    message:
      "--\(option) \"\(text)\" is not a time. Use 2026-11-18, 2026-11-18T09:30 or 2026-11-18T09:30:00+01:00."
  )
  let local = #"^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$"#
  if let match = text.range(of: local, options: .regularExpression), match == text.startIndex..<text.endIndex {
    let numbers = text.split(whereSeparator: { "-T:".contains($0) }).compactMap { Int($0) }
    var parts = DateComponents()
    parts.year = numbers[0]
    parts.month = numbers[1]
    parts.day = numbers[2]
    if numbers.count > 3 {
      parts.hour = numbers[3]
      parts.minute = numbers[4]
      parts.second = numbers.count > 5 ? numbers[5] : 0
    }
    // Built from parts: where daylight saving skips the time, Calendar gives the next real one.
    guard let date = calendar.date(from: parts) else { throw fault }
    let back = calendar.dateComponents([.year, .month, .day], from: date)
    guard back.year == parts.year, back.month == parts.month, back.day == parts.day,
      (parts.hour ?? 0) < 24, (parts.minute ?? 0) < 60, (parts.second ?? 0) < 60
    else { throw fault }
    return Moment(date: date, dayOnly: numbers.count == 3)
  }
  let zoned = ISO8601DateFormatter()
  for options: ISO8601DateFormatter.Options in [
    [.withInternetDateTime], [.withInternetDateTime, .withFractionalSeconds]
  ] {
    zoned.formatOptions = options
    if let date = zoned.date(from: text) { return Moment(date: date, dayOnly: false) }
  }
  throw fault
}

func stamp(_ date: Date) -> String {
  let formatter = ISO8601DateFormatter()
  formatter.timeZone = .current
  formatter.formatOptions = [.withInternetDateTime]
  return formatter.string(from: date)
}

func day(_ date: Date) -> String { localFormatter("yyyy-MM-dd").string(from: date) }

// MARK: Access

enum AppleApp: String {
  case calendar = "Calendar"
  case reminders = "Reminders"
  case contacts = "Contacts"

  var pane: String { self == .calendar ? "Calendars" : rawValue }
}

/// 0 not asked, 1 restricted, 2 denied, 3 full access, 4 write only (Calendar on macOS 14+).
func accessCode(_ app: AppleApp) -> Int {
  switch app {
  case .calendar: return EKEventStore.authorizationStatus(for: .event).rawValue
  case .reminders: return EKEventStore.authorizationStatus(for: .reminder).rawValue
  case .contacts: return CNContactStore.authorizationStatus(for: .contacts).rawValue
  }
}

func accessWord(_ app: AppleApp) -> String {
  switch accessCode(app) {
  case 0: return "not_asked"
  case 1: return "restricted"
  case 2: return "denied"
  case 3: return "granted"
  case 4: return "write_only"
  default: return "unknown"
  }
}

let eventStore = EKEventStore()
let contactStore = CNContactStore()

func ask(_ app: AppleApp) {
  let done = DispatchSemaphore(value: 0)
  switch app {
  case .contacts:
    contactStore.requestAccess(for: .contacts) { _, _ in done.signal() }
  case .calendar, .reminders:
    let type: EKEntityType = app == .calendar ? .event : .reminder
    if #available(macOS 14.0, *) {
      if app == .calendar {
        eventStore.requestFullAccessToEvents { _, _ in done.signal() }
      } else {
        eventStore.requestFullAccessToReminders { _, _ in done.signal() }
      }
    } else {
      eventStore.requestAccess(to: type) { _, _ in done.signal() }
    }
  }
  // The owner may take a while to answer the system prompt.
  _ = done.wait(timeout: .now() + 120)
  // On macOS 13 a store made before the grant stays empty until it is reset.
  if app != .contacts { eventStore.reset() }
}

func ensureAccess(_ app: AppleApp) throws {
  if accessCode(app) == 0 { ask(app) }
  let settings = "System Settings > Privacy & Security > \(app.pane)"
  switch accessCode(app) {
  case 3: return
  case 0:
    throw Failure(
      code: "not_asked",
      message:
        "macOS did not ask for \(app.rawValue) access, or the prompt had no answer in two minutes. It asks only when the app that started this command carries the \(app.rawValue) permission text, so run it from Arden, then answer the prompt."
    )
  case 4:
    throw Failure(
      code: "write_only",
      message:
        "Arden may only add events. To read or change them, the owner sets Full Access in \(settings)."
    )
  case 1:
    throw Failure(
      code: "restricted",
      message: "This Mac's settings (a profile or Screen Time) block \(app.rawValue) access.")
  default:
    throw Failure(
      code: "denied",
      message: "\(app.rawValue) access is off. The owner turns it on in \(settings).")
  }
}

// MARK: Shared pieces

func put(_ record: inout [String: Any], _ key: String, _ value: Any?) {
  guard let value = value else { return }
  if let text = value as? String, text.isEmpty { return }
  record[key] = value
}

func matches(_ query: String?, _ fields: [String?]) -> Bool {
  guard let query = query, !query.isEmpty else { return true }
  return fields.contains { $0?.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
}

func fullLink(_ text: String) throws -> URL {
  guard let link = URL(string: text), link.scheme != nil else {
    throw Failure(code: "usage", message: "--url needs a full link, such as https://example.com.")
  }
  return link
}

func alertMinutes(_ text: String) throws -> Double {
  guard let minutes = Double(text), minutes >= 0, minutes <= 40_320 else {
    throw Failure(
      code: "usage", message: "--alert is minutes before the start, from 0 to 40320 (4 weeks).")
  }
  return minutes
}

func priority(_ word: String) throws -> Int {
  guard let level = PRIORITIES.first(where: { $0.word == word }) else {
    throw Failure(code: "usage", message: "--priority is none, low, medium or high.")
  }
  return level.value
}

func repeatRule(_ text: String) throws -> EKRecurrenceRule {
  let frequencies: [String: EKRecurrenceFrequency] = [
    "daily": .daily, "weekly": .weekly, "monthly": .monthly, "yearly": .yearly
  ]
  guard let frequency = frequencies[text] else {
    throw Failure(code: "usage", message: "--repeat is daily, weekly, monthly or yearly.")
  }
  return EKRecurrenceRule(recurrenceWith: frequency, interval: 1, end: nil)
}

/// The repeat rule in words. "custom" marks a rule this command cannot describe in full
/// (chosen weekdays, positions in the month, or more than one rule).
func repeatWord(_ item: EKCalendarItem) -> String? {
  guard let rules = item.recurrenceRules, let rule = rules.first else { return nil }
  let words: [EKRecurrenceFrequency: String] = [
    .daily: "daily", .weekly: "weekly", .monthly: "monthly", .yearly: "yearly"
  ]
  var text = words[rule.frequency] ?? "custom"
  if rule.interval != 1 { text = "every \(rule.interval), \(text)" }
  let narrowed = [
    rule.daysOfTheWeek?.count, rule.daysOfTheMonth?.count, rule.daysOfTheYear?.count,
    rule.weeksOfTheYear?.count, rule.monthsOfTheYear?.count, rule.setPositions?.count
  ].contains { ($0 ?? 0) > 0 }
  if narrowed || rules.count > 1 { text += ", custom" }
  if let until = rule.recurrenceEnd?.endDate {
    text += ", until \(day(until))"
  } else if let count = rule.recurrenceEnd?.occurrenceCount, count > 0 {
    text += ", \(count) times"
  }
  return text
}

func targetCalendar(_ id: String?, for type: EKEntityType) throws -> EKCalendar {
  let what = type == .event ? "calendar" : "list"
  let fallback =
    type == .event
    ? eventStore.defaultCalendarForNewEvents : eventStore.defaultCalendarForNewReminders()
  guard
    let found = id == nil
      ? fallback
      : eventStore.calendars(for: type).first(where: { $0.calendarIdentifier == id })
  else {
    let listing = type == .event ? "arden-apple calendar list" : "arden-apple reminders lists"
    throw Failure(
      code: "not_found",
      message: id == nil
        ? "This Mac has no default \(what). Name one from `\(listing)`."
        : "No \(what) has the id \(id!). Take one from `\(listing)`.")
  }
  guard found.allowsContentModifications else {
    throw Failure(
      code: "read_only", message: "The \(what) \"\(found.title)\" is read-only. Pick another one.")
  }
  return found
}

func calendars(_ ids: [String]?, for type: EKEntityType) throws -> [EKCalendar]? {
  guard let ids = ids, !ids.isEmpty else { return nil }
  let all = eventStore.calendars(for: type)
  return try ids.map { id in
    guard let found = all.first(where: { $0.calendarIdentifier == id }) else {
      let listing = type == .event ? "arden-apple calendar list" : "arden-apple reminders lists"
      throw Failure(
        code: "not_found", message: "Nothing has the id \(id). Take one from `\(listing)`.")
    }
    return found
  }
}

func calendarRecord(_ item: EKCalendar, isDefault: Bool) -> [String: Any] {
  var record: [String: Any] = [
    "id": item.calendarIdentifier, "title": item.title,
    "writable": item.allowsContentModifications, "default": isDefault
  ]
  put(&record, "account", item.source?.title)
  return record
}

// MARK: Calendar

/// A repeating event's occurrences share one identifier, so its id also carries the start.
func eventID(_ event: EKEvent) -> String {
  let base = event.eventIdentifier ?? ""
  return event.hasRecurrenceRules || event.isDetached ? "\(base)|\(stamp(event.startDate))" : base
}

func findEvent(_ id: String) throws -> EKEvent {
  let missing = Failure(
    code: "not_found",
    message: "No event has this id. Search again with `arden-apple calendar events` and use the id it returns."
  )
  guard let bar = id.lastIndex(of: "|") else {
    guard let event = eventStore.event(withIdentifier: id) else { throw missing }
    // Without a start, EventKit returns the first occurrence, and a change would hit the wrong one.
    guard !event.hasRecurrenceRules else {
      throw Failure(
        code: "usage",
        message:
          "This event repeats. Use the id of one occurrence, as `arden-apple calendar events` returns it."
      )
    }
    return event
  }
  let base = String(id[..<bar])
  guard let start = try? parseMoment(String(id[id.index(after: bar)...]), option: "id").date
  else { throw missing }
  let window = eventStore.predicateForEvents(
    withStart: start.addingTimeInterval(-86_400), end: start.addingTimeInterval(86_400),
    calendars: nil)
  guard
    let event = eventStore.events(matching: window).first(where: {
      $0.eventIdentifier == base && abs($0.startDate.timeIntervalSince(start)) < 1
    })
  else { throw missing }
  return event
}

func eventRecord(_ event: EKEvent, full: Bool) -> [String: Any] {
  var record: [String: Any] = [
    "id": eventID(event),
    "title": event.title ?? "",
    "all_day": event.isAllDay,
    "start": event.isAllDay ? day(event.startDate) : stamp(event.startDate),
    "end": event.isAllDay ? day(event.endDate) : stamp(event.endDate),
    "calendar": event.calendar?.title ?? ""
  ]
  put(&record, "location", event.location)
  put(&record, "repeats", repeatWord(event))
  if event.status == .canceled { record["canceled"] = true }
  if event.hasAttendees { record["guests"] = event.attendees?.count ?? 0 }
  guard full else {
    if event.hasNotes { record["has_notes"] = true }
    return record
  }
  put(&record, "calendar_id", event.calendar?.calendarIdentifier)
  put(&record, "notes", event.notes)
  put(&record, "url", event.url?.absoluteString)
  put(&record, "time_zone", event.timeZone?.identifier)
  put(&record, "organizer", event.organizer?.name)
  // Alerts set as minutes before the start; one at a fixed time or place is left out.
  let alerts = (event.alarms ?? []).filter { $0.absoluteDate == nil && $0.structuredLocation == nil }
  if !alerts.isEmpty {
    record["alerts_minutes_before"] = alerts.map { Int((-$0.relativeOffset / 60).rounded()) }
  }
  if let attendees = event.attendees, !attendees.isEmpty {
    let answers: [EKParticipantStatus: String] = [
      .accepted: "accepted", .declined: "declined", .tentative: "tentative", .pending: "no_answer"
    ]
    record["guest_list"] = attendees.map { person -> [String: Any] in
      var guest: [String: Any] = ["answer": answers[person.participantStatus] ?? "unknown"]
      put(&guest, "name", person.name)
      // EventKit declares the address non-optional, yet a guest can have none.
      if let address = person.value(forKey: "URL") as? URL, address.scheme == "mailto" {
        put(&guest, "email", String(address.absoluteString.dropFirst("mailto:".count)))
      }
      if person.isCurrentUser { guest["you"] = true }
      return guest
    }
  }
  return record
}

func span(_ arguments: Arguments) throws -> EKSpan {
  switch arguments.value("span") ?? "this" {
  case "this": return .thisEvent
  case "future": return .futureEvents
  default: throw Failure(code: "usage", message: "--span is this or future.")
  }
}

/// The text fields and the calendar. The caller sets the times.
func applyEventFields(_ event: EKEvent, _ arguments: Arguments) throws {
  if let title = arguments.value("title") {
    guard !title.isEmpty else { throw Failure(code: "usage", message: "--title cannot be empty.") }
    event.title = title
  }
  if let location = arguments.value("location") { event.location = location.isEmpty ? nil : location }
  if let notes = arguments.value("notes") { event.notes = notes.isEmpty ? nil : notes }
  if let link = arguments.value("url") { event.url = try link.isEmpty ? nil : fullLink(link) }
  if let id = arguments.value("calendar") { event.calendar = try targetCalendar(id, for: .event) }
}

func runCalendar(_ verb: String, _ arguments: Arguments) throws {
  try ensureAccess(.calendar)
  switch verb {
  case "list":
    let fallback = eventStore.defaultCalendarForNewEvents?.calendarIdentifier
    emit(
      eventStore.calendars(for: .event).sorted { $0.title < $1.title }.map {
        calendarRecord($0, isDefault: $0.calendarIdentifier == fallback)
      })

  case "events":
    let limit = try arguments.limit(default: 50, most: 500)
    let from = try arguments.value("from").map { try parseMoment($0, option: "from") }
    let to = try arguments.value("to").map { try parseMoment($0, option: "to") }
    let start = from?.date ?? Date()
    var end = to?.date ?? start.addingTimeInterval(7 * 86_400)
    // A bare day as --to means through the end of that day.
    if to?.dayOnly == true { end = calendar.date(byAdding: .day, value: 1, to: end) ?? end }
    guard end > start else { throw Failure(code: "usage", message: "--to must be after --from.") }
    // EventKit searches at most four years in one call.
    guard end.timeIntervalSince(start) <= 4 * 365 * 86_400 else {
      throw Failure(code: "usage", message: "Search at most four years at a time.")
    }
    let chosen = try calendars(arguments.options["calendar"], for: .event)
    let found = eventStore.events(
      matching: eventStore.predicateForEvents(withStart: start, end: end, calendars: chosen)
    )
    .filter { matches(arguments.value("query"), [$0.title, $0.location, $0.notes]) }
    .sorted { $0.startDate < $1.startDate }
    emit([
      "from": stamp(start), "to": stamp(end),
      "events": found.prefix(limit).map { eventRecord($0, full: false) },
      "more": found.count > limit
    ])

  case "get":
    emit(eventRecord(try findEvent(try arguments.subject("event id")), full: true))

  case "create":
    let event = EKEvent(eventStore: eventStore)
    event.calendar = try targetCalendar(arguments.value("calendar"), for: .event)
    _ = try arguments.required("title")
    try applyEventFields(event, arguments)
    let start = try parseMoment(try arguments.required("start"), option: "start")
    let end = try arguments.value("end").map { try parseMoment($0, option: "end") }
    event.isAllDay = arguments.flags.contains("all-day") || (start.dayOnly && end?.dayOnly != false)
    event.startDate = start.date
    event.endDate = end?.date ?? (event.isAllDay ? start.date : start.date.addingTimeInterval(3600))
    guard event.endDate >= event.startDate else {
      throw Failure(code: "usage", message: "--end must not be before --start.")
    }
    if let rule = arguments.value("repeat") { event.addRecurrenceRule(try repeatRule(rule)) }
    if let text = arguments.value("alert") {
      event.addAlarm(EKAlarm(relativeOffset: -(try alertMinutes(text)) * 60))
    }
    try eventStore.save(event, span: .thisEvent, commit: true)
    emit(eventRecord(event, full: true))

  case "update":
    let event = try findEvent(try arguments.subject("event id"))
    guard event.calendar?.allowsContentModifications == true else {
      throw Failure(code: "read_only", message: "This event's calendar is read-only.")
    }
    try applyEventFields(event, arguments)
    let start = try arguments.value("start").map { try parseMoment($0, option: "start") }
    let end = try arguments.value("end").map { try parseMoment($0, option: "end") }
    let given = [start, end].compactMap { $0 }
    if let first = given.first {
      guard given.allSatisfy({ $0.dayOnly == first.dayOnly }) else {
        throw Failure(
          code: "usage", message: "Give --start and --end both as days or both as times.")
      }
      guard first.dayOnly == event.isAllDay || given.count == 2 else {
        throw Failure(
          code: "usage",
          message: event.isAllDay
            ? "This is an all-day event. To give it times, pass both --start and --end as times."
            : "This event has times. To make it all-day, pass both --start and --end as days.")
      }
      event.isAllDay = first.dayOnly
    }
    let length = event.endDate.timeIntervalSince(event.startDate)
    if let start = start {
      event.startDate = start.date
      // A new start alone moves the event and keeps its length.
      if end == nil { event.endDate = start.date.addingTimeInterval(length) }
    }
    if let end = end { event.endDate = end.date }
    guard event.endDate >= event.startDate else {
      throw Failure(code: "usage", message: "--end must not be before --start.")
    }
    try eventStore.save(event, span: try span(arguments), commit: true)
    emit(eventRecord(event, full: true))

  case "delete":
    let id = try arguments.subject("event id")
    let event = try findEvent(id)
    let title = event.title ?? ""
    try eventStore.remove(event, span: try span(arguments), commit: true)
    emit(["deleted": id, "title": title])

  default: break
  }
}

// MARK: Reminders

let PRIORITIES: [(word: String, value: Int)] = [("none", 0), ("high", 1), ("medium", 5), ("low", 9)]

func priorityWord(_ value: Int) -> String {
  switch value {
  case 0: return "none"
  case 1...4: return "high"
  case 5: return "medium"
  default: return "low"
  }
}

func dueText(_ parts: DateComponents?) -> String? {
  guard let parts = parts, let date = calendar.date(from: parts) else { return nil }
  return parts.hour == nil ? day(date) : stamp(date)
}

func reminderRecord(_ reminder: EKReminder) -> [String: Any] {
  var record: [String: Any] = [
    "id": reminder.calendarItemIdentifier,
    "title": reminder.title ?? "",
    "list": reminder.calendar?.title ?? "",
    "completed": reminder.isCompleted
  ]
  put(&record, "due", dueText(reminder.dueDateComponents))
  put(&record, "completed_at", reminder.completionDate.map(stamp))
  if reminder.priority != 0 { record["priority"] = priorityWord(reminder.priority) }
  put(&record, "notes", reminder.notes)
  put(&record, "url", reminder.url?.absoluteString)
  put(&record, "repeats", repeatWord(reminder))
  return record
}

func findReminder(_ id: String) throws -> EKReminder {
  guard let reminder = eventStore.calendarItem(withIdentifier: id) as? EKReminder else {
    throw Failure(
      code: "not_found",
      message: "No reminder has this id. Search again with `arden-apple reminders list` and use the id it returns."
    )
  }
  return reminder
}

func applyReminderFields(_ reminder: EKReminder, _ arguments: Arguments) throws {
  if let title = arguments.value("title") {
    guard !title.isEmpty else { throw Failure(code: "usage", message: "--title cannot be empty.") }
    reminder.title = title
  }
  if let notes = arguments.value("notes") { reminder.notes = notes.isEmpty ? nil : notes }
  if let link = arguments.value("url") { reminder.url = try link.isEmpty ? nil : fullLink(link) }
  if let id = arguments.value("list") { reminder.calendar = try targetCalendar(id, for: .reminder) }
  if let word = arguments.value("priority") { reminder.priority = try priority(word) }
  if let text = arguments.value("due") {
    // The alert at the old due time follows the new one. The owner's other alerts stay.
    let before = reminder.dueDateComponents.flatMap { calendar.date(from: $0) }
    for alarm in reminder.alarms ?? [] {
      guard let at = alarm.absoluteDate, let before = before,
        abs(at.timeIntervalSince(before)) < 60
      else { continue }
      reminder.removeAlarm(alarm)
    }
    if text.isEmpty {
      reminder.dueDateComponents = nil
    } else {
      let due = try parseMoment(text, option: "due")
      let fields: Set<Calendar.Component> =
        due.dayOnly ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute]
      var parts = calendar.dateComponents(fields, from: due.date)
      parts.calendar = calendar
      if !due.dayOnly { parts.timeZone = .current }
      reminder.dueDateComponents = parts
      if !due.dayOnly { reminder.addAlarm(EKAlarm(absoluteDate: due.date)) }
    }
  }
}

func runReminders(_ verb: String, _ arguments: Arguments) throws {
  try ensureAccess(.reminders)
  switch verb {
  case "lists":
    let fallback = eventStore.defaultCalendarForNewReminders()?.calendarIdentifier
    emit(
      eventStore.calendars(for: .reminder).sorted { $0.title < $1.title }.map {
        calendarRecord($0, isDefault: $0.calendarIdentifier == fallback)
      })

  case "list":
    let limit = try arguments.limit(default: 50, most: 500)
    let chosen = try calendars(arguments.options["list"], for: .reminder)
    let before = try arguments.value("due-before").map { try parseMoment($0, option: "due-before") }
    let predicate =
      arguments.flags.contains("completed")
      ? eventStore.predicateForCompletedReminders(
        withCompletionDateStarting: nil, ending: nil, calendars: chosen)
      : eventStore.predicateForIncompleteReminders(
        withDueDateStarting: nil, ending: nil, calendars: chosen)
    let done = DispatchSemaphore(value: 0)
    var fetched: [EKReminder] = []
    eventStore.fetchReminders(matching: predicate) { reminders in
      fetched = reminders ?? []
      done.signal()
    }
    done.wait()
    let found = fetched.filter { reminder in
      guard matches(arguments.value("query"), [reminder.title, reminder.notes]) else { return false }
      guard let before = before else { return true }
      // With --due-before, a reminder with no due date is left out.
      guard let parts = reminder.dueDateComponents, let due = calendar.date(from: parts) else {
        return false
      }
      let cut =
        before.dayOnly ? calendar.date(byAdding: .day, value: 1, to: before.date)! : before.date
      return due < cut
    }
    .sorted { left, right in
      let a = left.dueDateComponents.flatMap { calendar.date(from: $0) }
      let b = right.dueDateComponents.flatMap { calendar.date(from: $0) }
      switch (a, b) {
      case let (a?, b?) where a != b: return a < b
      case (_?, nil): return true
      case (nil, _?): return false
      default: return (left.title ?? "") < (right.title ?? "")
      }
    }
    emit(["reminders": found.prefix(limit).map(reminderRecord), "more": found.count > limit])

  case "get":
    emit(reminderRecord(try findReminder(try arguments.subject("reminder id"))))

  case "create":
    let reminder = EKReminder(eventStore: eventStore)
    reminder.calendar = try targetCalendar(arguments.value("list"), for: .reminder)
    _ = try arguments.required("title")
    try applyReminderFields(reminder, arguments)
    if let rule = arguments.value("repeat") {
      guard reminder.dueDateComponents != nil else {
        throw Failure(code: "usage", message: "A repeating reminder needs --due.")
      }
      reminder.addRecurrenceRule(try repeatRule(rule))
    }
    try eventStore.save(reminder, commit: true)
    emit(reminderRecord(reminder))

  case "update":
    let reminder = try findReminder(try arguments.subject("reminder id"))
    try applyReminderFields(reminder, arguments)
    try eventStore.save(reminder, commit: true)
    emit(reminderRecord(reminder))

  case "complete":
    let reminder = try findReminder(try arguments.subject("reminder id"))
    let complete = !arguments.flags.contains("undo")
    reminder.isCompleted = complete
    try eventStore.save(reminder, commit: true)
    var record = reminderRecord(reminder)
    // Reminders files a repeating reminder's finished occurrence as a copy and moves this one on.
    if complete && !reminder.isCompleted {
      record["note"] = "This occurrence is done. The reminder repeats, so it now shows its next due date."
    }
    emit(record)

  case "delete":
    let id = try arguments.subject("reminder id")
    let reminder = try findReminder(id)
    let title = reminder.title ?? ""
    try eventStore.remove(reminder, commit: true)
    emit(["deleted": id, "title": title])

  default: break
  }
}

// MARK: Contacts

func labeled<Value>(_ values: [CNLabeledValue<Value>], _ text: (Value) -> String) -> [[String: Any]] {
  values.map { entry in
    var record: [String: Any] = ["value": text(entry.value)]
    put(&record, "label", entry.label.map { CNLabeledValue<NSString>.localizedString(forLabel: $0) })
    return record
  }
}

func contactRecord(_ contact: CNContact, full: Bool) -> [String: Any] {
  var record: [String: Any] = ["id": contact.identifier]
  put(&record, "name", CNContactFormatter.string(from: contact, style: .fullName))
  put(&record, "organization", contact.organizationName)
  if !contact.emailAddresses.isEmpty {
    record["emails"] = labeled(contact.emailAddresses) { $0 as String }
  }
  if !contact.phoneNumbers.isEmpty {
    record["phones"] = labeled(contact.phoneNumbers) { $0.stringValue }
  }
  guard full else { return record }
  put(&record, "nickname", contact.nickname)
  put(&record, "job_title", contact.jobTitle)
  put(&record, "department", contact.departmentName)
  if let birthday = contact.birthday, let month = birthday.month, let date = birthday.day {
    let year = birthday.year.map { String(format: "%04d", $0) } ?? "----"
    record["birthday"] = String(format: "%@-%02d-%02d", year, month, date)
  }
  if !contact.postalAddresses.isEmpty {
    record["addresses"] = labeled(contact.postalAddresses) {
      CNPostalAddressFormatter.string(from: $0, style: .mailingAddress)
        .replacingOccurrences(of: "\n", with: ", ")
    }
  }
  if !contact.urlAddresses.isEmpty {
    record["links"] = labeled(contact.urlAddresses) { $0 as String }
  }
  return record
}

func runContacts(_ verb: String, _ arguments: Arguments) throws {
  try ensureAccess(.contacts)
  let summaryKeys: [CNKeyDescriptor] = [
    CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
    CNContactIdentifierKey as CNKeyDescriptor, CNContactOrganizationNameKey as CNKeyDescriptor,
    CNContactEmailAddressesKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor
  ]
  switch verb {
  case "search":
    let limit = try arguments.limit(default: 20, most: 100)
    let query = try arguments.subject("name, email or phone number")
    let digits = query.filter(\.isNumber).count
    let predicate: NSPredicate
    if query.contains("@") {
      predicate = CNContact.predicateForContacts(matchingEmailAddress: query)
    } else if digits >= 3, query.allSatisfy({ $0.isNumber || " +-()".contains($0) }) {
      predicate = CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: query))
    } else {
      predicate = CNContact.predicateForContacts(matchingName: query)
    }
    let found = try contactStore.unifiedContacts(matching: predicate, keysToFetch: summaryKeys)
    emit([
      "contacts": found.prefix(limit).map { contactRecord($0, full: false) },
      "more": found.count > limit
    ])

  case "get":
    let id = try arguments.subject("contact id")
    let keys =
      summaryKeys + [
        CNContactNicknameKey, CNContactJobTitleKey, CNContactDepartmentNameKey,
        CNContactBirthdayKey, CNContactPostalAddressesKey, CNContactUrlAddressesKey
      ].map { $0 as CNKeyDescriptor }
    do {
      emit(
        contactRecord(
          try contactStore.unifiedContact(withIdentifier: id, keysToFetch: keys), full: true))
    } catch let error as CNError where error.code == .recordDoesNotExist {
      throw Failure(
        code: "not_found",
        message: "No contact has this id. Search again with `arden-apple contacts search`.")
    }

  default: break
  }
}

// MARK: Main

/// Faults in the values. With the word and option checks in `run`, they come before macOS is
/// asked for anything, so a mistyped command never shows the permission prompt.
func checkValues(_ app: String, _ verb: String, _ arguments: Arguments) throws {
  if ["get", "update", "delete", "complete", "search"].contains(verb) {
    _ = try arguments.subject(app == "contacts" && verb == "search" ? "name, email or phone number" : "id")
  }
  if verb == "create" {
    _ = try arguments.required("title")
    if app == "calendar" { _ = try arguments.required("start") }
  }
  for option in ["from", "to", "start", "end", "due", "due-before"] {
    // Only --due may be empty: on update it clears the due date.
    guard let text = arguments.value(option), !(text.isEmpty && option == "due") else { continue }
    _ = try parseMoment(text, option: option)
  }
  if arguments.value("limit") != nil {
    _ = try arguments.limit(default: 1, most: app == "contacts" ? 100 : 500)
  }
  if let rule = arguments.value("repeat") { _ = try repeatRule(rule) }
  if arguments.value("span") != nil { _ = try span(arguments) }
  if let word = arguments.value("priority") { _ = try priority(word) }
  if let link = arguments.value("url") { _ = try link.isEmpty ? nil : fullLink(link) }
  if let text = arguments.value("alert") { _ = try alertMinutes(text) }
}

/// Every command and the options it takes.
let COMMANDS: [String: [String: [String]]] = [
  "calendar": [
    "list": [],
    "events": ["from", "to", "calendar", "query", "limit"],
    "get": [],
    "create": [
      "title", "start", "end", "all-day", "calendar", "location", "notes", "url", "repeat", "alert"
    ],
    "update": ["title", "start", "end", "calendar", "location", "notes", "url", "span"],
    "delete": ["span"]
  ],
  "reminders": [
    "lists": [],
    "list": ["list", "completed", "due-before", "query", "limit"],
    "get": [],
    "create": ["title", "due", "list", "notes", "priority", "url", "repeat"],
    "update": ["title", "due", "list", "notes", "priority", "url"],
    "complete": ["undo"],
    "delete": []
  ],
  "contacts": ["search": ["limit"], "get": []]
]

func run() throws {
  let tokens = Array(CommandLine.arguments.dropFirst())
  if tokens.isEmpty || ["help", "--help", "-h"].contains(tokens[0]) {
    print(USAGE)
    return
  }
  if tokens[0] == "--version" {
    print("arden-apple \(VERSION)")
    return
  }
  let arguments = try Arguments(tokens)
  let app = arguments.positional.first ?? ""
  if app == "status" {
    emit([
      "calendar": accessWord(.calendar), "reminders": accessWord(.reminders),
      "contacts": accessWord(.contacts)
    ])
    return
  }
  let verb = arguments.positional.count > 1 ? arguments.positional[1] : ""
  guard let verbs = COMMANDS[app] else {
    throw Failure(
      code: "usage",
      message: "The first word is status, calendar, reminders or contacts. See `arden-apple help`.")
  }
  guard let options = verbs[verb] else {
    throw Failure(
      code: "usage",
      message: "\(app) takes \(verbs.keys.sorted().joined(separator: ", ")). See `arden-apple help`.")
  }
  try arguments.allow(options)
  try checkValues(app, verb, arguments)
  let takesSubject = ["get", "update", "delete", "complete", "search"].contains(verb)
  guard arguments.positional.count <= (takesSubject ? 3 : 2) else {
    throw Failure(
      code: "usage",
      message: "Unexpected word \"\(arguments.positional.last!)\". Put a value with spaces in quotes.")
  }
  switch app {
  case "calendar": try runCalendar(verb, arguments)
  case "reminders": try runReminders(verb, arguments)
  default: try runContacts(verb, arguments)
  }
}

do {
  try run()
} catch {
  let failure =
    error as? Failure ?? Failure(code: "failed", message: error.localizedDescription)
  let data = try! JSONSerialization.data(
    withJSONObject: ["error": failure.code, "message": failure.message],
    options: [.sortedKeys, .withoutEscapingSlashes])
  FileHandle.standardError.write(data)
  FileHandle.standardError.write(Data("\n".utf8))
  exit(1)
}
