import ApplicationServices
import Compression
import Contacts
import EventKit
import Foundation
import SQLite3

// arden-apple: Calendar, Reminders, Contacts, Notes and Messages on this Mac, for Arden's engine.
// The engine's mac_* tools run it with an argument list or over MCP stdio and read JSON output.
// A fault prints {"error", "message"} on stderr and exits 1; the message says what to do next.
// macOS asks the owner for each app on first use, and names the app that started the engine:
// Arden, whose permission text is in package.json (`extendInfo`). A terminal that starts the
// development build is named instead.

let VERSION = "1"

let USAGE = """
arden-apple \(VERSION): Calendar, Reminders, Contacts, Notes and Messages on this Mac, as JSON.

  arden-apple status
  arden-apple mcp [--modes SPEC]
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
  arden-apple notes folders
  arden-apple notes list [--folder ID] [--query TEXT] [--limit N]
  arden-apple notes get ID
  arden-apple notes create --title TEXT --body TEXT [--folder ID] [--format plain|html]
  arden-apple notes append ID --body TEXT [--format plain|html]
  arden-apple notes update ID [--title TEXT] --body TEXT [--format plain|html]
  arden-apple messages chats [--query TEXT] [--limit N]
  arden-apple messages read CHAT_ID [--before WHEN] [--before-rowid N] [--limit N]
  arden-apple messages search QUERY [--chat CHAT_ID] [--from WHEN] [--to WHEN] [--limit N]
  arden-apple messages since --rowid N [--limit N] [--include-self]
  arden-apple messages since --head
  arden-apple messages send --to RECIPIENT --body TEXT [--service imessage|sms]
  arden-apple messages send --chat CHAT_ID --body TEXT

WHEN is 2026-11-18 (a day), 2026-11-18T09:30 (this Mac's time zone) or 2026-11-18T09:30:00+01:00.
RULE is daily, weekly, monthly or yearly. LEVEL is none, low, medium or high.
SPEC is a JSON object or comma-separated pairs (calendar=act,reminders=act,contacts=read,notes=off,messages=off).
Any command also accepts --modes SPEC. An empty value clears a field on update: --location "" or --due "".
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

  static let switches: Set<String> = ["all-day", "completed", "undo", "head", "include-self"]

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
  let referenceNanoseconds: Int64
}

let calendar = Calendar.current

func referenceNanoseconds(wholeSeconds: Int64, subsecondNanoseconds: Int64) -> Int64 {
  let (mul, mulOverflow) = wholeSeconds.multipliedReportingOverflow(by: 1_000_000_000)
  if mulOverflow {
    return wholeSeconds >= 0 ? Int64.max : Int64.min
  }
  let (sum, addOverflow) = mul.addingReportingOverflow(subsecondNanoseconds)
  if addOverflow {
    return subsecondNanoseconds >= 0 ? Int64.max : Int64.min
  }
  return sum
}

func parseFractionalNanoseconds(_ digits: Substring) -> Int64 {
  let prefix = String(digits.prefix(9))
  let padded = prefix + String(repeating: "0", count: max(0, 9 - prefix.count))
  return Int64(padded) ?? 0
}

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
  let local = #"^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$"#
  if let match = text.range(of: local, options: .regularExpression), match == text.startIndex..<text.endIndex {
    let mainAndFrac = text.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
    let numbers = mainAndFrac[0].split(whereSeparator: { "-T:".contains($0) }).compactMap { Int($0) }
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
    guard let baseDate = calendar.date(from: parts) else { throw fault }
    let back = calendar.dateComponents([.year, .month, .day], from: baseDate)
    guard back.year == parts.year, back.month == parts.month, back.day == parts.day,
      (parts.hour ?? 0) < 24, (parts.minute ?? 0) < 60, (parts.second ?? 0) < 60
    else { throw fault }
    let subsecNs = mainAndFrac.count > 1 ? parseFractionalNanoseconds(mainAndFrac[1]) : 0
    let wholeSec = Int64(baseDate.timeIntervalSinceReferenceDate.rounded())
    let date = subsecNs == 0
      ? baseDate
      : Date(timeIntervalSinceReferenceDate: Double(wholeSec) + Double(subsecNs) / 1_000_000_000.0)
    return Moment(
      date: date,
      dayOnly: numbers.count == 3,
      referenceNanoseconds: referenceNanoseconds(wholeSeconds: wholeSec, subsecondNanoseconds: subsecNs)
    )
  }
  let zonedPattern = #"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$"#
  if let regex = try? NSRegularExpression(pattern: zonedPattern),
    let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
    let baseRange = Range(match.range(at: 1), in: text),
    let tzRange = Range(match.range(at: 3), in: text)
  {
    let wholeText = String(text[baseRange]) + String(text[tzRange])
    let zoned = ISO8601DateFormatter()
    zoned.formatOptions = [.withInternetDateTime]
    if let baseDate = zoned.date(from: wholeText) {
      let subsecNs: Int64
      if match.range(at: 2).location != NSNotFound, let fracRange = Range(match.range(at: 2), in: text) {
        subsecNs = parseFractionalNanoseconds(text[fracRange])
      } else {
        subsecNs = 0
      }
      let wholeSec = Int64(baseDate.timeIntervalSinceReferenceDate.rounded())
      let date = subsecNs == 0
        ? baseDate
        : Date(timeIntervalSinceReferenceDate: Double(wholeSec) + Double(subsecNs) / 1_000_000_000.0)
      return Moment(
        date: date,
        dayOnly: false,
        referenceNanoseconds: referenceNanoseconds(wholeSeconds: wholeSec, subsecondNanoseconds: subsecNs)
      )
    }
  }
  let zoned = ISO8601DateFormatter()
  for options: ISO8601DateFormatter.Options in [
    [.withInternetDateTime], [.withInternetDateTime, .withFractionalSeconds]
  ] {
    zoned.formatOptions = options
    if let date = zoned.date(from: text) {
      let secs = date.timeIntervalSinceReferenceDate
      let wholeSec = Int64(floor(secs))
      let subsecNs = Int64(((secs - Double(wholeSec)) * 1_000_000_000.0).rounded())
      return Moment(
        date: date,
        dayOnly: false,
        referenceNanoseconds: referenceNanoseconds(wholeSeconds: wholeSec, subsecondNanoseconds: subsecNs)
      )
    }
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

func runCalendar(_ verb: String, _ arguments: Arguments) throws -> Any {
  try ensureAccess(.calendar)
  switch verb {
  case "list":
    let fallback = eventStore.defaultCalendarForNewEvents?.calendarIdentifier
    return eventStore.calendars(for: .event).sorted { $0.title < $1.title }.map {
      calendarRecord($0, isDefault: $0.calendarIdentifier == fallback)
    }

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
    return [
      "from": stamp(start), "to": stamp(end),
      "events": found.prefix(limit).map { eventRecord($0, full: false) },
      "more": found.count > limit
    ]

  case "get":
    return eventRecord(try findEvent(try arguments.subject("event id")), full: true)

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
    return eventRecord(event, full: true)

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
    return eventRecord(event, full: true)

  case "delete":
    let id = try arguments.subject("event id")
    let event = try findEvent(id)
    let title = event.title ?? ""
    try eventStore.remove(event, span: try span(arguments), commit: true)
    return ["deleted": id, "title": title]

  default:
    throw Failure(code: "usage", message: "Unknown calendar verb \(verb).")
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

func runReminders(_ verb: String, _ arguments: Arguments) throws -> Any {
  try ensureAccess(.reminders)
  switch verb {
  case "lists":
    let fallback = eventStore.defaultCalendarForNewReminders()?.calendarIdentifier
    return eventStore.calendars(for: .reminder).sorted { $0.title < $1.title }.map {
      calendarRecord($0, isDefault: $0.calendarIdentifier == fallback)
    }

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
    return ["reminders": found.prefix(limit).map(reminderRecord), "more": found.count > limit]

  case "get":
    return reminderRecord(try findReminder(try arguments.subject("reminder id")))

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
    return reminderRecord(reminder)

  case "update":
    let reminder = try findReminder(try arguments.subject("reminder id"))
    try applyReminderFields(reminder, arguments)
    try eventStore.save(reminder, commit: true)
    return reminderRecord(reminder)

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
    return record

  case "delete":
    let id = try arguments.subject("reminder id")
    let reminder = try findReminder(id)
    let title = reminder.title ?? ""
    try eventStore.remove(reminder, commit: true)
    return ["deleted": id, "title": title]

  default:
    throw Failure(code: "usage", message: "Unknown reminders verb \(verb).")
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

func runContacts(_ verb: String, _ arguments: Arguments) throws -> Any {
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
    return [
      "contacts": found.prefix(limit).map { contactRecord($0, full: false) },
      "more": found.count > limit
    ]

  case "get":
    let id = try arguments.subject("contact id")
    let keys =
      summaryKeys + [
        CNContactNicknameKey, CNContactJobTitleKey, CNContactDepartmentNameKey,
        CNContactBirthdayKey, CNContactPostalAddressesKey, CNContactUrlAddressesKey
      ].map { $0 as CNKeyDescriptor }
    do {
      return contactRecord(
        try contactStore.unifiedContact(withIdentifier: id, keysToFetch: keys), full: true)
    } catch let error as CNError where error.code == .recordDoesNotExist {
      throw Failure(
        code: "not_found",
        message: "No contact has this id. Search again with `arden-apple contacts search`.")
    }

  default:
    throw Failure(code: "usage", message: "Unknown contacts verb \(verb).")
  }
}

// MARK: App Modes

enum AppMode: String {
  case off
  case read
  case act
}

let APP_DISPLAY_NAME: [String: String] = [
  "calendar": "Calendar",
  "reminders": "Reminders",
  "contacts": "Contacts",
  "notes": "Notes",
  "messages": "Messages"
]

let DEFAULT_APP_MODES: [String: AppMode] = [
  "calendar": .act,
  "reminders": .act,
  "contacts": .read,
  "notes": .off,
  "messages": .off
]

func normalizeAppMode(app: String, mode: AppMode) -> AppMode {
  // Contacts is strictly read-only.
  if app == "contacts" && mode == .act { return .read }
  return mode
}

func allowsOperation(app: String, readOnly: Bool, modes: [String: AppMode]) -> Bool {
  let mode = modes[app] ?? .off
  switch mode {
  case .off: return false
  case .read: return readOnly
  case .act: return true
  }
}

func isReadOnlyCommand(app: String, verb: String) -> Bool {
  switch app {
  case "calendar": return ["list", "events", "get"].contains(verb)
  case "reminders": return ["lists", "list", "get"].contains(verb)
  case "contacts": return true
  case "notes": return ["folders", "list", "get"].contains(verb)
  case "messages": return ["chats", "read", "search", "since"].contains(verb)
  default: return false
  }
}

func enforceMode(app: String, readOnly: Bool, modes: [String: AppMode]?) throws {
  guard let modes = modes else { return }
  guard allowsOperation(app: app, readOnly: readOnly, modes: modes) else {
    let mode = modes[app] ?? .off
    let name = APP_DISPLAY_NAME[app] ?? app
    throw Failure(
      code: "disabled",
      message: "Apple \(name) is set to \(mode.rawValue) in Settings > Connections."
    )
  }
}

func modesDictionary(_ modes: [String: AppMode]) -> [String: String] {
  var result: [String: String] = [:]
  for (app, mode) in modes {
    result[app] = mode.rawValue
  }
  return result
}

func applyModesUpdate(_ raw: [String: Any], onto base: [String: AppMode]) throws -> [String: AppMode] {
  var updated = base
  for (key, value) in raw {
    let app = key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard APP_DISPLAY_NAME[app] != nil else {
      throw Failure(code: "usage", message: "Unknown app \"\(key)\" in modes.")
    }
    guard let modeText = value as? String,
      let parsed = AppMode(rawValue: modeText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    else {
      throw Failure(
        code: "usage",
        message: "Mode for \(app) must be off, read or act."
      )
    }
    updated[app] = normalizeAppMode(app: app, mode: parsed)
  }
  return updated
}

func parseModesSpec(_ raw: String) throws -> [String: AppMode] {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else {
    throw Failure(code: "usage", message: "--modes cannot be empty.")
  }
  if trimmed.hasPrefix("{") {
    guard let data = trimmed.data(using: .utf8),
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else {
      throw Failure(
        code: "usage",
        message: "--modes JSON must be an object mapping app names to off, read or act."
      )
    }
    return try applyModesUpdate(object, onto: DEFAULT_APP_MODES)
  }
  var parsed: [String: Any] = [:]
  for entry in trimmed.split(separator: ",", omittingEmptySubsequences: true) {
    let parts = entry.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
    guard parts.count == 2 else {
      throw Failure(
        code: "usage",
        message: "--modes expects JSON or comma-separated app=mode pairs (for example notes=read,messages=off)."
      )
    }
    parsed[String(parts[0])] = String(parts[1])
  }
  return try applyModesUpdate(parsed, onto: DEFAULT_APP_MODES)
}

func extractModesArg(_ tokens: [String]) throws -> ([String: AppMode]?, [String]) {
  var modes: [String: AppMode]? = nil
  var rest: [String] = []
  var index = 0
  while index < tokens.count {
    let token = tokens[index]
    if token == "--modes" {
      guard index + 1 < tokens.count else {
        throw Failure(code: "usage", message: "--modes needs a value.")
      }
      modes = try parseModesSpec(tokens[index + 1])
      index += 2
      continue
    }
    if token.hasPrefix("--modes=") {
      let spec = String(token.dropFirst("--modes=".count))
      modes = try parseModesSpec(spec)
      index += 1
      continue
    }
    rest.append(token)
    if token.hasPrefix("--"), token.count > 2, !token.contains("=") {
      let name = String(token.dropFirst(2))
      if !Arguments.switches.contains(name), index + 1 < tokens.count {
        rest.append(tokens[index + 1])
        index += 2
        continue
      }
    }
    index += 1
  }
  return (modes, rest)
}

// MARK: FDA & Automation Status Probes

func userHomePath() -> String {
  if let envHome = ProcessInfo.processInfo.environment["HOME"], !envHome.isEmpty {
    return envHome
  }
  return FileManager.default.homeDirectoryForCurrentUser.path
}

func messagesDbPath() -> String {
  "\(userHomePath())/Library/Messages/chat.db"
}

func notesDbPath() -> String {
  "\(userHomePath())/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite"
}

func probeReadablePath(_ path: String) -> String {
  let fd = open(path, O_RDONLY)
  if fd >= 0 {
    close(fd)
    return "granted"
  }
  switch errno {
  case EPERM, EACCES: return "denied"
  case ENOENT: return "not_found"
  default: return "unknown"
  }
}

func probeAutomation(_ bundleId: String) -> String {
  let target = NSAppleEventDescriptor(bundleIdentifier: bundleId)
  guard let aeDesc = target.aeDesc else { return "unknown" }
  let status = AEDeterminePermissionToAutomateTarget(
    aeDesc,
    AEEventClass(typeWildCard),
    AEEventID(typeWildCard),
    false
  )
  switch status {
  case OSStatus(noErr): return "granted"
  case OSStatus(-1744): return "not_asked"
  case OSStatus(-1743): return "denied"
  case OSStatus(-600): return "app_not_running"
  default: return "unknown"
  }
}

func buildStatusPayload() -> [String: Any] {
  let notesRead = probeReadablePath(notesDbPath())
  let messagesRead = probeReadablePath(messagesDbPath())
  let fda: String
  if notesRead == "granted" || messagesRead == "granted" {
    fda = "granted"
  } else if notesRead == "denied" || messagesRead == "denied" {
    fda = "denied"
  } else {
    fda = "unknown"
  }
  return [
    "calendar": accessWord(.calendar),
    "reminders": accessWord(.reminders),
    "contacts": accessWord(.contacts),
    "full_disk_access": fda,
    "notes": [
      "read_sqlite": notesRead,
      "automation": probeAutomation("com.apple.Notes")
    ],
    "messages": [
      "read_sqlite": messagesRead,
      "automation": probeAutomation("com.apple.MobileSMS")
    ]
  ]
}

// MARK: Read-Only SQLite Helpers

let SQLITE_TRANSIENT_DESTRUCTOR = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

func openReadOnlySQLite(path: String, appLabel: String) throws -> OpaquePointer {
  let fd = open(path, O_RDONLY)
  if fd < 0 {
    let err = errno
    if err == EPERM || err == EACCES {
      throw Failure(
        code: "full_disk_access_required",
        message:
          "Full Disk Access is required to read \(appLabel). Turn it on in System Settings > Privacy & Security > Full Disk Access > Arden."
      )
    }
    if err == ENOENT {
      throw Failure(
        code: "not_found",
        message: "\(appLabel) database was not found on this Mac. Open \(appLabel) once first."
      )
    }
    throw Failure(
      code: "failed",
      message: "Could not open \(appLabel) database: \(String(cString: strerror(err)))."
    )
  }
  close(fd)

  let uri = URL(fileURLWithPath: path).absoluteString + "?mode=ro"
  var db: OpaquePointer? = nil
  let rc = sqlite3_open_v2(uri, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil)
  guard rc == SQLITE_OK, let handle = db else {
    let errText = db.map { String(cString: sqlite3_errmsg($0)) } ?? "sqlite error \(rc)"
    if let handle = db { sqlite3_close_v2(handle) }
    if rc == SQLITE_PERM || rc == SQLITE_AUTH {
      throw Failure(
        code: "full_disk_access_required",
        message:
          "Full Disk Access is required to read \(appLabel). Turn it on in System Settings > Privacy & Security > Full Disk Access > Arden."
      )
    }
    throw Failure(code: "failed", message: "Could not open \(appLabel) database: \(errText).")
  }
  sqlite3_busy_timeout(handle, 2000)
  sqlite3_exec(handle, "PRAGMA query_only = ON;", nil, nil, nil)
  return handle
}

func prepareStmt(_ db: OpaquePointer, _ sql: String) throws -> OpaquePointer {
  var stmt: OpaquePointer? = nil
  let rc = sqlite3_prepare_v2(db, sql, -1, &stmt, nil)
  guard rc == SQLITE_OK, let prepared = stmt else {
    let errText = String(cString: sqlite3_errmsg(db))
    if rc == SQLITE_BUSY || rc == SQLITE_LOCKED {
      throw Failure(code: "busy", message: "SQLite database is locked or busy: \(errText).")
    }
    throw Failure(code: "failed", message: "SQLite query failed (\(rc)): \(errText).")
  }
  return prepared
}

func stepStmt(_ db: OpaquePointer, _ stmt: OpaquePointer) throws -> Bool {
  let rc = sqlite3_step(stmt)
  switch rc {
  case SQLITE_ROW:
    return true
  case SQLITE_DONE:
    return false
  case SQLITE_BUSY, SQLITE_LOCKED:
    let errText = String(cString: sqlite3_errmsg(db))
    throw Failure(code: "busy", message: "SQLite database is locked or busy: \(errText).")
  default:
    let errText = String(cString: sqlite3_errmsg(db))
    throw Failure(code: "failed", message: "SQLite query failed (\(rc)): \(errText).")
  }
}

func bindText(_ stmt: OpaquePointer, _ index: Int32, _ value: String) {
  _ = value.withCString { cstr in
    sqlite3_bind_text(stmt, index, cstr, -1, SQLITE_TRANSIENT_DESTRUCTOR)
  }
}

func bindInt64(_ stmt: OpaquePointer, _ index: Int32, _ value: Int64) {
  sqlite3_bind_int64(stmt, index, value)
}

func bindDouble(_ stmt: OpaquePointer, _ index: Int32, _ value: Double) {
  sqlite3_bind_double(stmt, index, value)
}

func colText(_ stmt: OpaquePointer, _ col: Int32) -> String? {
  guard sqlite3_column_type(stmt, col) != SQLITE_NULL,
    let ptr = sqlite3_column_text(stmt, col)
  else { return nil }
  return String(cString: ptr)
}

func colInt64(_ stmt: OpaquePointer, _ col: Int32) -> Int64? {
  guard sqlite3_column_type(stmt, col) != SQLITE_NULL else { return nil }
  return sqlite3_column_int64(stmt, col)
}

func colDouble(_ stmt: OpaquePointer, _ col: Int32) -> Double? {
  guard sqlite3_column_type(stmt, col) != SQLITE_NULL else { return nil }
  return sqlite3_column_double(stmt, col)
}

func colBlob(_ stmt: OpaquePointer, _ col: Int32) -> Data? {
  guard sqlite3_column_type(stmt, col) == SQLITE_BLOB else { return nil }
  let count = Int(sqlite3_column_bytes(stmt, col))
  guard count > 0, let ptr = sqlite3_column_blob(stmt, col) else { return nil }
  return Data(bytes: ptr, count: count)
}

func tableColumns(_ db: OpaquePointer, table: String) throws -> Set<String> {
  var columns: Set<String> = []
  let stmt = try prepareStmt(db, "PRAGMA table_info(\(table));")
  defer { sqlite3_finalize(stmt) }
  while try stepStmt(db, stmt) {
    if let name = colText(stmt, 1) {
      columns.insert(name)
    }
  }
  return columns
}

// MARK: Injection-Safe AppleEvents Helper

func fourCharCode(_ text: String) -> FourCharCode {
  var code: FourCharCode = 0
  for byte in text.utf8.prefix(4) {
    code = (code << 8) | FourCharCode(byte)
  }
  return code
}

func runAppleScriptSubroutine(
  source: String,
  handler: String = "arden_run",
  args: [String],
  appName: String,
  bundleId: String,
  notFoundMessage: String,
  retryOnNotRunning: Bool = true
) throws -> NSAppleEventDescriptor {
  guard let script = NSAppleScript(source: source) else {
    throw Failure(code: "failed", message: "Could not initialize AppleScript for \(appName).")
  }
  var compileError: NSDictionary? = nil
  guard script.compileAndReturnError(&compileError) else {
    let detail = (compileError?[NSAppleScript.errorMessage] as? String) ?? "unknown compile error"
    throw Failure(code: "failed", message: "Could not compile \(appName) script: \(detail).")
  }

  let event = NSAppleEventDescriptor(
    eventClass: AEEventClass(fourCharCode("ascr")),
    eventID: AEEventID(fourCharCode("psbr")),
    targetDescriptor: NSAppleEventDescriptor.null(),
    returnID: AEReturnID(kAutoGenerateReturnID),
    transactionID: AETransactionID(kAnyTransactionID)
  )
  event.setParam(
    NSAppleEventDescriptor(string: handler.lowercased()),
    forKeyword: AEKeyword(fourCharCode("snam"))
  )
  let paramList = NSAppleEventDescriptor.list()
  for (idx, value) in args.enumerated() {
    paramList.insert(NSAppleEventDescriptor(string: value), at: idx + 1)
  }
  event.setParam(paramList, forKeyword: AEKeyword(fourCharCode("----")))

  var execError: NSDictionary? = nil
  let result = script.executeAppleEvent(event, error: &execError)
  guard let err = execError else { return result }

  let number = (err[NSAppleScript.errorNumber] as? Int) ?? 0
  let brief = (err[NSAppleScript.errorMessage] as? String)
    ?? (err[NSAppleScript.errorBriefMessage] as? String)
    ?? "AppleEvents error \(number)"

  if number == -600 && retryOnNotRunning {
    let launcher = NSAppleScript(source: "tell application id \"\(bundleId)\" to launch")
    var launchErr: NSDictionary? = nil
    _ = launcher?.executeAndReturnError(&launchErr)
    Thread.sleep(forTimeInterval: 0.4)
    return try runAppleScriptSubroutine(
      source: source,
      handler: handler,
      args: args,
      appName: appName,
      bundleId: bundleId,
      notFoundMessage: notFoundMessage,
      retryOnNotRunning: false
    )
  }

  switch number {
  case -1743:
    throw Failure(
      code: "automation_denied",
      message:
        "Arden is not allowed to control \(appName). Turn it on in System Settings > Privacy & Security > Automation > Arden."
    )
  case -1744:
    throw Failure(
      code: "automation_not_asked",
      message:
        "macOS did not grant \(appName) Automation permission. Run this from Arden and allow \(appName) when prompted."
    )
  case -1728, -1719:
    throw Failure(code: "not_found", message: notFoundMessage)
  case -10001:
    throw Failure(code: "locked", message: "This note is locked and cannot be edited.")
  case -600:
    throw Failure(
      code: "unavailable",
      message: "\(appName) is not running or could not be reached."
    )
  default:
    throw Failure(code: "failed", message: "\(appName) failed: \(brief)")
  }
}

// MARK: Pure-Swift Gzip + Protobuf Note Decoder

func gunzip(_ data: Data) -> Data? {
  guard data.count >= 18 else { return nil }
  let bytes = [UInt8](data)
  guard bytes[0] == 0x1f, bytes[1] == 0x8b, bytes[2] == 0x08 else { return nil }
  let flags = bytes[3]
  var pos = 10
  let trailerStart = bytes.count - 8

  if (flags & 0x04) != 0 {
    guard pos + 2 <= trailerStart else { return nil }
    let xlen = Int(bytes[pos]) | (Int(bytes[pos + 1]) << 8)
    pos += 2 + xlen
    guard pos <= trailerStart else { return nil }
  }
  if (flags & 0x08) != 0 {
    while pos < trailerStart && bytes[pos] != 0 { pos += 1 }
    guard pos < trailerStart else { return nil }
    pos += 1
  }
  if (flags & 0x10) != 0 {
    while pos < trailerStart && bytes[pos] != 0 { pos += 1 }
    guard pos < trailerStart else { return nil }
    pos += 1
  }
  if (flags & 0x02) != 0 {
    pos += 2
    guard pos <= trailerStart else { return nil }
  }
  guard pos <= trailerStart else { return nil }

  let deflateSlice = Data(bytes[pos..<trailerStart])
  let maxOutputBytes = 16 * 1024 * 1024
  let chunkSize = 65_536

  return deflateSlice.withUnsafeBytes { rawSrc -> Data? in
    guard let srcBase = rawSrc.bindMemory(to: UInt8.self).baseAddress else { return nil }
    let streamPtr = UnsafeMutablePointer<compression_stream>.allocate(capacity: 1)
    defer { streamPtr.deallocate() }
    guard compression_stream_init(streamPtr, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
      return nil
    }
    defer { compression_stream_destroy(streamPtr) }

    streamPtr.pointee.src_ptr = srcBase
    streamPtr.pointee.src_size = deflateSlice.count

    var output = Data()
    var buffer = [UInt8](repeating: 0, count: chunkSize)
    while true {
      let status: compression_status = buffer.withUnsafeMutableBufferPointer { dstBuf in
        streamPtr.pointee.dst_ptr = dstBuf.baseAddress!
        streamPtr.pointee.dst_size = chunkSize
        return compression_stream_process(streamPtr, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
      }
      let produced = chunkSize - streamPtr.pointee.dst_size
      if produced > 0 {
        if output.count + produced > maxOutputBytes { return nil }
        output.append(contentsOf: buffer[0..<produced])
      }
      switch status {
      case COMPRESSION_STATUS_OK:
        if produced == 0 && streamPtr.pointee.src_size == 0 { return output }
      case COMPRESSION_STATUS_END:
        return output
      default:
        return nil
      }
    }
  }
}

struct ProtoWireReader {
  let bytes: [UInt8]
  var pos: Int = 0

  init(_ data: Data) {
    self.bytes = [UInt8](data)
  }

  mutating func readVarint() -> UInt64? {
    var result: UInt64 = 0
    var shift: UInt64 = 0
    while pos < bytes.count && shift < 64 {
      let byte = bytes[pos]
      pos += 1
      result |= UInt64(byte & 0x7f) << shift
      if (byte & 0x80) == 0 { return result }
      shift += 7
    }
    return nil
  }

  mutating func nextLengthDelimitedField(targetField: UInt64) -> Data? {
    while pos < bytes.count {
      guard let tag = readVarint() else { return nil }
      let fieldNumber = tag >> 3
      let wireType = tag & 0x07
      switch wireType {
      case 0:
        guard readVarint() != nil else { return nil }
      case 1:
        guard pos + 8 <= bytes.count else { return nil }
        pos += 8
      case 2:
        guard let len = readVarint(), len <= UInt64(bytes.count - pos) else { return nil }
        let start = pos
        pos += Int(len)
        if fieldNumber == targetField {
          return Data(bytes[start..<pos])
        }
      case 5:
        guard pos + 4 <= bytes.count else { return nil }
        pos += 4
      default:
        return nil
      }
    }
    return nil
  }
}

func extractNoteProtoText(_ proto: Data) -> String? {
  var root = ProtoWireReader(proto)
  guard let documentData = root.nextLengthDelimitedField(targetField: 2) else { return nil }
  var doc = ProtoWireReader(documentData)
  guard let noteData = doc.nextLengthDelimitedField(targetField: 3) else { return nil }
  var note = ProtoWireReader(noteData)
  guard let textData = note.nextLengthDelimitedField(targetField: 2) else { return nil }
  return String(data: textData, encoding: .utf8)
}

func decodeNoteBody(_ blob: Data) -> String? {
  if blob.count >= 2 && blob[0] == 0x1f && blob[1] == 0x8b {
    guard let unzipped = gunzip(blob) else { return nil }
    return extractNoteProtoText(unzipped)
  }
  return extractNoteProtoText(blob)
}

func truncateUtf8(_ text: String, maxBytes: Int) -> (String, Bool) {
  let utf8 = text.utf8
  guard utf8.count > maxBytes else { return (text, false) }
  var end = text.startIndex
  var total = 0
  for ch in text {
    let size = ch.utf8.count
    if total + size > maxBytes { break }
    total += size
    end = text.index(after: end)
  }
  return (String(text[..<end]), true)
}

// MARK: Pure-Swift typedstream Decoder (Messages attributedBody)

func decodeTypedstreamText(_ data: Data) -> String? {
  guard data.count >= 16 else { return nil }
  let bytes = [UInt8](data)
  let magic: [UInt8] = [0x04, 0x0b] + Array("streamtyped".utf8)
  guard bytes.count >= magic.count else { return nil }
  for i in 0..<magic.count where bytes[i] != magic[i] { return nil }

  func findSubsequence(_ needle: [UInt8], from start: Int) -> Int? {
    guard !needle.isEmpty, start + needle.count <= bytes.count else { return nil }
    let limit = bytes.count - needle.count
    for i in start...limit {
      var ok = true
      for j in 0..<needle.count {
        if bytes[i + j] != needle[j] {
          ok = false
          break
        }
      }
      if ok { return i }
    }
    return nil
  }

  let nsStringNeedle = Array("NSString".utf8)
  let nsMutableStringNeedle = Array("NSMutableString".utf8)
  let markerEnd: Int
  if let idx = findSubsequence(nsStringNeedle, from: magic.count) {
    markerEnd = idx + nsStringNeedle.count
  } else if let idx = findSubsequence(nsMutableStringNeedle, from: magic.count) {
    markerEnd = idx + nsMutableStringNeedle.count
  } else {
    return nil
  }

  guard let tagIdx = findSubsequence([0x01, 0x2b], from: markerEnd) else { return nil }
  var pos = tagIdx + 2
  guard pos < bytes.count else { return nil }

  let first = bytes[pos]
  pos += 1
  let length: Int
  if first < 0x80 {
    length = Int(first)
  } else if first == 0x80 {
    return nil
  } else if first == 0x81 {
    guard pos + 2 <= bytes.count else { return nil }
    length = Int(bytes[pos]) | (Int(bytes[pos + 1]) << 8)
    pos += 2
  } else if first == 0x82 {
    guard pos + 4 <= bytes.count else { return nil }
    let val =
      UInt32(bytes[pos])
      | (UInt32(bytes[pos + 1]) << 8)
      | (UInt32(bytes[pos + 2]) << 16)
      | (UInt32(bytes[pos + 3]) << 24)
    length = Int(val)
    pos += 4
  } else if first == 0x83 {
    guard pos + 4 <= bytes.count else { return nil }
    let raw =
      UInt32(bytes[pos])
      | (UInt32(bytes[pos + 1]) << 8)
      | (UInt32(bytes[pos + 2]) << 16)
      | (UInt32(bytes[pos + 3]) << 24)
    let signed = Int32(bitPattern: raw)
    guard signed >= 0 else { return nil }
    length = Int(signed)
    pos += 4
  } else if first == 0x84 {
    guard pos + 8 <= bytes.count else { return nil }
    var val: UInt64 = 0
    for i in 0..<8 {
      val |= UInt64(bytes[pos + i]) << UInt64(i * 8)
    }
    pos += 8
    guard val <= UInt64(bytes.count - pos) else { return nil }
    length = Int(val)
  } else {
    return nil
  }

  guard length >= 0, pos + length <= bytes.count else { return nil }
  let slice = Data(bytes[pos..<(pos + length)])
  guard let decoded = String(data: slice, encoding: .utf8) else { return nil }
  let cleaned = decoded.replacingOccurrences(of: "\u{FFFC}", with: "")
  if cleaned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return nil
  }
  return cleaned
}

// MARK: Notes

func escapeHtml(_ text: String) -> String {
  text
    .replacingOccurrences(of: "&", with: "&amp;")
    .replacingOccurrences(of: "<", with: "&lt;")
    .replacingOccurrences(of: ">", with: "&gt;")
    .replacingOccurrences(of: "\"", with: "&quot;")
    .replacingOccurrences(of: "'", with: "&#39;")
}

func plainTextToHtml(_ text: String) -> String {
  let normalized = text
    .replacingOccurrences(of: "\r\n", with: "\n")
    .replacingOccurrences(of: "\r", with: "\n")
  let lines = normalized.components(separatedBy: "\n")
  return lines.map { line in
    line.isEmpty ? "<div><br></div>" : "<div>\(escapeHtml(line))</div>"
  }.joined()
}

func stripHtmlToPlainText(_ html: String) -> String {
  var text = html
  let breaks = [
    #"(?i)<br\s*/?>"#,
    #"(?i)</(div|p|h[1-6]|li|tr)>"#
  ]
  for pattern in breaks {
    text = text.replacingOccurrences(of: pattern, with: "\n", options: .regularExpression)
  }
  text = text.replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
  let entities: [(String, String)] = [
    ("&nbsp;", " "),
    ("&amp;", "&"),
    ("&lt;", "<"),
    ("&gt;", ">"),
    ("&quot;", "\""),
    ("&#39;", "'"),
    ("&apos;", "'")
  ]
  for (from, to) in entities {
    text = text.replacingOccurrences(of: from, with: to)
  }
  while text.contains("\n\n\n") {
    text = text.replacingOccurrences(of: "\n\n\n", with: "\n\n")
  }
  return text.trimmingCharacters(in: .whitespacesAndNewlines)
}

func notesFormat(_ arguments: Arguments) throws -> String {
  let fmt = arguments.value("format") ?? "plain"
  guard fmt == "plain" || fmt == "html" else {
    throw Failure(code: "usage", message: "--format is plain or html.")
  }
  return fmt
}

struct NoteStoreSchema {
  let storeUUID: String
  let noteEnt: Int64
  let folderEnt: Int64
  let accountEnt: Int64?
  let createCol: String?
  let modCol: String?
  let accountCol: String?
  let folderCol: String?
  let titleCol: String
  let folderTitleCol: String
  let accountNameCol: String?
  let hasSnippet: Bool
  let hasLocked: Bool
  let hasDeleted: Bool
  let hasFolderType: Bool
  let hasNoteDataFk: Bool
  let hasIdentifier: Bool
  let hasNoteDataTable: Bool

  static func inspect(_ db: OpaquePointer) throws -> NoteStoreSchema {
    var storeUUID = "local"
    if let stmt = try? prepareStmt(db, "SELECT Z_UUID FROM Z_METADATA LIMIT 1;") {
      defer { sqlite3_finalize(stmt) }
      if (try? stepStmt(db, stmt)) == true, let uuid = colText(stmt, 0), !uuid.isEmpty {
        storeUUID = uuid
      }
    }

    var entByName: [String: Int64] = [:]
    let entStmt = try prepareStmt(
      db,
      "SELECT Z_NAME, Z_ENT FROM Z_PRIMARYKEY WHERE Z_NAME IN ('ICNote', 'ICFolder', 'ICAccount');"
    )
    defer { sqlite3_finalize(entStmt) }
    while try stepStmt(db, entStmt) {
      if let name = colText(entStmt, 0), let ent = colInt64(entStmt, 1) {
        entByName[name] = ent
      }
    }
    guard let noteEnt = entByName["ICNote"], let folderEnt = entByName["ICFolder"] else {
      throw Failure(code: "failed", message: "Unsupported Apple Notes database schema.")
    }

    let cols = try tableColumns(db, table: "ZICCLOUDSYNCINGOBJECT")
    let pick: ([String]) -> String? = { candidates in candidates.first { cols.contains($0) } }
    let noteDataCols = try tableColumns(db, table: "ZICNOTEDATA")

    return NoteStoreSchema(
      storeUUID: storeUUID,
      noteEnt: noteEnt,
      folderEnt: folderEnt,
      accountEnt: entByName["ICAccount"],
      createCol: pick(["ZCREATIONDATE3", "ZCREATIONDATE1", "ZCREATIONDATE"]),
      modCol: pick(["ZMODIFICATIONDATE1", "ZMODIFICATIONDATE"]),
      accountCol: pick(["ZACCOUNT4", "ZACCOUNT3", "ZACCOUNT2", "ZACCOUNT"]),
      folderCol: pick(["ZFOLDER", "ZFOLDER1"]),
      titleCol: pick(["ZTITLE1", "ZTITLE"]) ?? "ZTITLE1",
      folderTitleCol: pick(["ZTITLE2", "ZTITLE1", "ZTITLE"]) ?? "ZTITLE2",
      accountNameCol: pick(["ZNAME", "ZTITLE2", "ZTITLE1", "ZTITLE"]),
      hasSnippet: cols.contains("ZSNIPPET"),
      hasLocked: cols.contains("ZISPASSWORDPROTECTED"),
      hasDeleted: cols.contains("ZMARKEDFORDELETION"),
      hasFolderType: cols.contains("ZFOLDERTYPE"),
      hasNoteDataFk: cols.contains("ZNOTEDATA"),
      hasIdentifier: cols.contains("ZIDENTIFIER"),
      hasNoteDataTable: noteDataCols.contains("ZDATA")
    )
  }

  func noteRef(_ pk: Int64) -> String { "x-coredata://\(storeUUID)/ICNote/p\(pk)" }
  func folderRef(_ pk: Int64) -> String { "x-coredata://\(storeUUID)/ICFolder/p\(pk)" }
}

func parseCoreDataPK(_ ref: String, entity: String) -> Int64? {
  let marker = "/\(entity)/p"
  if let range = ref.range(of: marker) {
    let tail = String(ref[range.upperBound...])
    if let pk = Int64(tail) { return pk }
  }
  if ref.hasPrefix("p"), let pk = Int64(ref.dropFirst()) { return pk }
  if let pk = Int64(ref) { return pk }
  return nil
}

func coreDataStamp(_ seconds: Double?) -> String? {
  guard let seconds = seconds, seconds != 0 else { return nil }
  return stamp(Date(timeIntervalSinceReferenceDate: seconds))
}

func notesFoldersSQLite() throws -> [[String: Any]] {
  let db = try openReadOnlySQLite(path: notesDbPath(), appLabel: "Apple Notes")
  defer { sqlite3_close_v2(db) }
  let schema = try NoteStoreSchema.inspect(db)

  let deletedFolderFilter = schema.hasDeleted ? "AND COALESCE(f.ZMARKEDFORDELETION, 0) = 0" : ""
  let folderTypeFilter = schema.hasFolderType ? "AND COALESCE(f.ZFOLDERTYPE, 0) != 1" : ""
  let deletedNoteFilter = schema.hasDeleted ? "AND COALESCE(n.ZMARKEDFORDELETION, 0) = 0" : ""
  let accountJoin: String
  let accountExpr: String
  if let accountCol = schema.accountCol, let accountNameCol = schema.accountNameCol {
    accountJoin = "LEFT JOIN ZICCLOUDSYNCINGOBJECT a ON a.Z_PK = f.\(accountCol)"
    accountExpr = "a.\(accountNameCol)"
  } else {
    accountJoin = ""
    accountExpr = "NULL"
  }
  let countExpr: String
  if let folderCol = schema.folderCol {
    countExpr =
      "(SELECT COUNT(*) FROM ZICCLOUDSYNCINGOBJECT n WHERE n.Z_ENT = ?1 AND n.\(folderCol) = f.Z_PK \(deletedNoteFilter))"
  } else {
    countExpr = "0"
  }

  let sql = """
    SELECT f.Z_PK, f.\(schema.folderTitleCol), \(accountExpr), \(countExpr)
    FROM ZICCLOUDSYNCINGOBJECT f
    \(accountJoin)
    WHERE f.Z_ENT = ?2
      \(deletedFolderFilter)
      \(folderTypeFilter)
    ORDER BY COALESCE(\(accountExpr), '') ASC, COALESCE(f.\(schema.folderTitleCol), '') ASC;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, schema.noteEnt)
  bindInt64(stmt, 2, schema.folderEnt)

  var folders: [[String: Any]] = []
  while try stepStmt(db, stmt) {
    guard let pk = colInt64(stmt, 0) else { continue }
    let name = colText(stmt, 1) ?? ""
    if name.isEmpty { continue }
    var record: [String: Any] = [
      "id": schema.folderRef(pk),
      "name": name,
      "note_count": Int(colInt64(stmt, 3) ?? 0)
    ]
    put(&record, "account", colText(stmt, 2))
    folders.append(record)
  }
  return folders
}

func resolveFolderPK(_ db: OpaquePointer, schema: NoteStoreSchema, ref: String) throws -> Int64 {
  if let pk = parseCoreDataPK(ref, entity: "ICFolder") {
    let stmt = try prepareStmt(
      db, "SELECT Z_PK FROM ZICCLOUDSYNCINGOBJECT WHERE Z_ENT = ?1 AND Z_PK = ?2 LIMIT 1;")
    defer { sqlite3_finalize(stmt) }
    bindInt64(stmt, 1, schema.folderEnt)
    bindInt64(stmt, 2, pk)
    if try stepStmt(db, stmt) { return pk }
  }
  if schema.hasIdentifier {
    let stmt = try prepareStmt(
      db, "SELECT Z_PK FROM ZICCLOUDSYNCINGOBJECT WHERE Z_ENT = ?1 AND ZIDENTIFIER = ?2 LIMIT 1;")
    defer { sqlite3_finalize(stmt) }
    bindInt64(stmt, 1, schema.folderEnt)
    bindText(stmt, 2, ref)
    if try stepStmt(db, stmt), let pk = colInt64(stmt, 0) { return pk }
  }
  throw Failure(
    code: "not_found",
    message: "No notes folder has this id. Check `arden-apple notes folders` and use the id it returns."
  )
}

func notesListSQLite(_ arguments: Arguments) throws -> [String: Any] {
  let db = try openReadOnlySQLite(path: notesDbPath(), appLabel: "Apple Notes")
  defer { sqlite3_close_v2(db) }
  let schema = try NoteStoreSchema.inspect(db)
  let limit = try arguments.limit(default: 30, most: 200)
  let query = arguments.value("query")

  var folderFilterPk: Int64? = nil
  if let folderId = arguments.value("folder"), !folderId.isEmpty {
    folderFilterPk = try resolveFolderPK(db, schema: schema, ref: folderId)
  }

  let createExpr = schema.createCol.map { "n.\($0)" } ?? "NULL"
  let modExpr = schema.modCol.map { "n.\($0)" } ?? "NULL"
  let snippetExpr = schema.hasSnippet ? "n.ZSNIPPET" : "NULL"
  let lockedExpr = schema.hasLocked ? "COALESCE(n.ZISPASSWORDPROTECTED, 0)" : "0"
  let deletedNoteFilter = schema.hasDeleted ? "AND COALESCE(n.ZMARKEDFORDELETION, 0) = 0" : ""

  let folderJoin: String
  let folderNameExpr: String
  let folderPkExpr: String
  let folderTypeFilter: String
  if let folderCol = schema.folderCol {
    folderJoin = "LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON f.Z_PK = n.\(folderCol)"
    folderNameExpr = "f.\(schema.folderTitleCol)"
    folderPkExpr = "f.Z_PK"
    folderTypeFilter = schema.hasFolderType ? "AND COALESCE(f.ZFOLDERTYPE, 0) != 1" : ""
  } else {
    folderJoin = ""
    folderNameExpr = "NULL"
    folderPkExpr = "NULL"
    folderTypeFilter = ""
  }

  let accountJoin: String
  let accountExpr: String
  if let accountCol = schema.accountCol, let accountNameCol = schema.accountNameCol {
    let fkExpr = schema.folderCol != nil ? "COALESCE(f.\(accountCol), n.\(accountCol))" : "n.\(accountCol)"
    accountJoin = "LEFT JOIN ZICCLOUDSYNCINGOBJECT a ON a.Z_PK = \(fkExpr)"
    accountExpr = "a.\(accountNameCol)"
  } else {
    accountJoin = ""
    accountExpr = "NULL"
  }

  let dataJoin: String
  let dataExpr: String
  if schema.hasNoteDataTable {
    if schema.hasNoteDataFk {
      dataJoin = "LEFT JOIN ZICNOTEDATA nd ON nd.Z_PK = n.ZNOTEDATA"
    } else {
      dataJoin = "LEFT JOIN ZICNOTEDATA nd ON nd.ZNOTE = n.Z_PK"
    }
    dataExpr = "nd.ZDATA"
  } else {
    dataJoin = ""
    dataExpr = "NULL"
  }

  let folderWhere = (folderFilterPk != nil && schema.folderCol != nil) ? "AND n.\(schema.folderCol!) = ?2" : ""
  let orderExpr = "COALESCE(\(modExpr), \(createExpr), 0) DESC, n.Z_PK DESC"

  let sql = """
    SELECT
      n.Z_PK,
      n.\(schema.titleCol),
      \(snippetExpr),
      \(folderPkExpr),
      \(folderNameExpr),
      \(accountExpr),
      \(createExpr),
      \(modExpr),
      \(lockedExpr),
      \(dataExpr)
    FROM ZICCLOUDSYNCINGOBJECT n
    \(folderJoin)
    \(accountJoin)
    \(dataJoin)
    WHERE n.Z_ENT = ?1
      \(deletedNoteFilter)
      \(folderTypeFilter)
      \(folderWhere)
    ORDER BY \(orderExpr);
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, schema.noteEnt)
  if let folderPk = folderFilterPk, schema.folderCol != nil {
    bindInt64(stmt, 2, folderPk)
  }

  var results: [[String: Any]] = []
  var hasMore = false
  let hasQuery = query != nil && !query!.isEmpty

  while try stepStmt(db, stmt) {
    guard let pk = colInt64(stmt, 0) else { continue }
    let title = colText(stmt, 1) ?? ""
    let snippet = colText(stmt, 2)
    let folderPk = colInt64(stmt, 3)
    let folderName = colText(stmt, 4)
    let accountName = colText(stmt, 5)
    let created = colDouble(stmt, 6)
    let modified = colDouble(stmt, 7)
    let locked = (colInt64(stmt, 8) ?? 0) != 0
    let dataBlob = locked ? nil : colBlob(stmt, 9)

    // Skip empty CoreData stub rows.
    if title.isEmpty && (snippet ?? "").isEmpty && dataBlob == nil && !locked { continue }

    var resolvedSnippet = locked ? nil : snippet
    if hasQuery {
      if locked {
        guard matches(query, [title]) else { continue }
      } else if !matches(query, [title, snippet]) {
        guard let blob = dataBlob, let decoded = decodeNoteBody(blob), matches(query, [decoded]) else {
          continue
        }
        if (resolvedSnippet ?? "").isEmpty {
          resolvedSnippet = String(decoded.prefix(160))
        }
      }
    }

    if results.count >= limit {
      hasMore = true
      break
    }

    var record: [String: Any] = [
      "id": schema.noteRef(pk),
      "title": title,
      "locked": locked
    ]
    if !locked {
      put(&record, "snippet", resolvedSnippet)
    }
    put(&record, "folder", folderName)
    if let fpk = folderPk { record["folder_id"] = schema.folderRef(fpk) }
    put(&record, "account", accountName)
    put(&record, "created_at", coreDataStamp(created))
    put(&record, "modified_at", coreDataStamp(modified))
    results.append(record)
  }

  return ["notes": results, "more": hasMore, "source": "sqlite"]
}

func notesGetSQLite(_ noteRef: String) throws -> [String: Any] {
  let db = try openReadOnlySQLite(path: notesDbPath(), appLabel: "Apple Notes")
  defer { sqlite3_close_v2(db) }
  let schema = try NoteStoreSchema.inspect(db)

  let createExpr = schema.createCol.map { "n.\($0)" } ?? "NULL"
  let modExpr = schema.modCol.map { "n.\($0)" } ?? "NULL"
  let lockedExpr = schema.hasLocked ? "COALESCE(n.ZISPASSWORDPROTECTED, 0)" : "0"
  let deletedNoteFilter = schema.hasDeleted ? "AND COALESCE(n.ZMARKEDFORDELETION, 0) = 0" : ""

  let folderJoin: String
  let folderNameExpr: String
  let folderPkExpr: String
  if let folderCol = schema.folderCol {
    folderJoin = "LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON f.Z_PK = n.\(folderCol)"
    folderNameExpr = "f.\(schema.folderTitleCol)"
    folderPkExpr = "f.Z_PK"
  } else {
    folderJoin = ""
    folderNameExpr = "NULL"
    folderPkExpr = "NULL"
  }

  let accountJoin: String
  let accountExpr: String
  if let accountCol = schema.accountCol, let accountNameCol = schema.accountNameCol {
    let fkExpr = schema.folderCol != nil ? "COALESCE(f.\(accountCol), n.\(accountCol))" : "n.\(accountCol)"
    accountJoin = "LEFT JOIN ZICCLOUDSYNCINGOBJECT a ON a.Z_PK = \(fkExpr)"
    accountExpr = "a.\(accountNameCol)"
  } else {
    accountJoin = ""
    accountExpr = "NULL"
  }

  let dataJoin: String
  let dataExpr: String
  if schema.hasNoteDataTable {
    if schema.hasNoteDataFk {
      dataJoin = "LEFT JOIN ZICNOTEDATA nd ON nd.Z_PK = n.ZNOTEDATA"
    } else {
      dataJoin = "LEFT JOIN ZICNOTEDATA nd ON nd.ZNOTE = n.Z_PK"
    }
    dataExpr = "nd.ZDATA"
  } else {
    dataJoin = ""
    dataExpr = "NULL"
  }

  let lookupClause: String
  let pkMatch = parseCoreDataPK(noteRef, entity: "ICNote")
  if pkMatch != nil {
    lookupClause = "n.Z_PK = ?2"
  } else if schema.hasIdentifier {
    lookupClause = "n.ZIDENTIFIER = ?2"
  } else {
    throw Failure(
      code: "not_found",
      message: "No note has this id. Search again with `arden-apple notes list` and use the id it returns."
    )
  }

  let sql = """
    SELECT
      n.Z_PK,
      n.\(schema.titleCol),
      \(folderPkExpr),
      \(folderNameExpr),
      \(accountExpr),
      \(createExpr),
      \(modExpr),
      \(lockedExpr),
      \(dataExpr)
    FROM ZICCLOUDSYNCINGOBJECT n
    \(folderJoin)
    \(accountJoin)
    \(dataJoin)
    WHERE n.Z_ENT = ?1
      AND \(lookupClause)
      \(deletedNoteFilter)
    LIMIT 1;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, schema.noteEnt)
  if let pk = pkMatch {
    bindInt64(stmt, 2, pk)
  } else {
    bindText(stmt, 2, noteRef)
  }

  guard try stepStmt(db, stmt), let pk = colInt64(stmt, 0) else {
    throw Failure(
      code: "not_found",
      message: "No note has this id. Search again with `arden-apple notes list` and use the id it returns."
    )
  }

  let title = colText(stmt, 1) ?? ""
  let folderPk = colInt64(stmt, 2)
  let folderName = colText(stmt, 3)
  let accountName = colText(stmt, 4)
  let created = colDouble(stmt, 5)
  let modified = colDouble(stmt, 6)
  let locked = (colInt64(stmt, 7) ?? 0) != 0

  var record: [String: Any] = [
    "id": schema.noteRef(pk),
    "title": title,
    "locked": locked,
    "source": "sqlite"
  ]
  put(&record, "folder", folderName)
  if let fpk = folderPk { record["folder_id"] = schema.folderRef(fpk) }
  put(&record, "account", accountName)
  put(&record, "created_at", coreDataStamp(created))
  put(&record, "modified_at", coreDataStamp(modified))

  if !locked, let blob = colBlob(stmt, 8), let body = decodeNoteBody(blob) {
    let (capped, truncated) = truncateUtf8(body, maxBytes: 512 * 1024)
    record["body"] = capped
    if truncated { record["truncated"] = true }
  }
  return record
}

func notesAccessFailure() -> Failure {
  Failure(
    code: "full_disk_access_required",
    message:
      "Full Disk Access or Notes Automation permission is required to read Apple Notes. Turn on Full Disk Access in System Settings > Privacy & Security > Full Disk Access > Arden, or allow Notes in System Settings > Privacy & Security > Automation > Arden."
  )
}

func notesFoldersAppleEvents() throws -> [[String: Any]] {
  let source = """
    on arden_run()
      tell application id "com.apple.Notes"
        set outList to {}
        repeat with acc in accounts
          set accName to name of acc
          repeat with f in folders of acc
            set fName to name of f
            if fName is not "Recently Deleted" then
              set end of outList to {id of f, fName, accName, (count of notes of f) as text}
            end if
          end repeat
        end repeat
        return outList
      end tell
    end arden_run
    """
  let result = try runAppleScriptSubroutine(
    source: source,
    args: [],
    appName: "Notes",
    bundleId: "com.apple.Notes",
    notFoundMessage: "Could not read Apple Notes folders."
  )
  var folders: [[String: Any]] = []
  if result.numberOfItems > 0 {
    for i in 1...result.numberOfItems {
      guard let row = result.atIndex(i), row.numberOfItems >= 4 else { continue }
      var record: [String: Any] = [
        "id": row.atIndex(1)?.stringValue ?? "",
        "name": row.atIndex(2)?.stringValue ?? "",
        "note_count": Int(row.atIndex(4)?.stringValue ?? "0") ?? 0
      ]
      put(&record, "account", row.atIndex(3)?.stringValue)
      folders.append(record)
    }
  }
  return folders
}

func notesListAppleEvents(_ arguments: Arguments) throws -> [String: Any] {
  let limit = try arguments.limit(default: 30, most: 200)
  let folderId = arguments.value("folder") ?? ""
  let query = arguments.value("query")
  let source = """
    on arden_run(folderId)
      tell application id "com.apple.Notes"
        set outList to {}
        if folderId is not "" then
          set targetFolder to folder id folderId
          set fName to name of targetFolder
          repeat with n in notes of targetFolder
            set isLocked to "0"
            try
              if password protected of n then set isLocked to "1"
            end try
            set bodyVal to ""
            if isLocked is "0" then
              try
                set bodyVal to plaintext of n
              on error
                set bodyVal to body of n
              end try
            end if
            set end of outList to {id of n, name of n, fName, folderId, creation date of n, modification date of n, isLocked, bodyVal}
          end repeat
        else
          repeat with f in folders
            set fName to name of f
            if fName is not "Recently Deleted" then
              set fId to id of f
              repeat with n in notes of f
                set isLocked to "0"
                try
                  if password protected of n then set isLocked to "1"
                end try
                set bodyVal to ""
                if isLocked is "0" then
                  try
                    set bodyVal to plaintext of n
                  on error
                    set bodyVal to body of n
                  end try
                end if
                set end of outList to {id of n, name of n, fName, fId, creation date of n, modification date of n, isLocked, bodyVal}
              end repeat
            end if
          end repeat
        end if
        return outList
      end tell
    end arden_run
    """
  let result = try runAppleScriptSubroutine(
    source: source,
    args: [folderId],
    appName: "Notes",
    bundleId: "com.apple.Notes",
    notFoundMessage: "No notes folder has this id. Check `arden-apple notes folders` and use the id it returns."
  )
  struct Row {
    let modDate: Date
    let record: [String: Any]
  }
  var matched: [Row] = []
  if result.numberOfItems > 0 {
    for i in 1...result.numberOfItems {
      guard let item = result.atIndex(i), item.numberOfItems >= 8 else { continue }
      let id = item.atIndex(1)?.stringValue ?? ""
      let title = item.atIndex(2)?.stringValue ?? ""
      let fName = item.atIndex(3)?.stringValue ?? ""
      let fId = item.atIndex(4)?.stringValue ?? ""
      let created = item.atIndex(5)?.dateValue
      let modified = item.atIndex(6)?.dateValue
      let locked = (item.atIndex(7)?.stringValue ?? "0") == "1"
      let rawBody = locked ? "" : (item.atIndex(8)?.stringValue ?? "")
      let plain = rawBody.contains("<") ? stripHtmlToPlainText(rawBody) : rawBody
      if !matches(query, [title, locked ? nil : plain]) { continue }
      var rec: [String: Any] = ["id": id, "title": title, "locked": locked]
      if !locked {
        let snippet = String(plain.prefix(160))
        put(&rec, "snippet", snippet)
      }
      put(&rec, "folder", fName)
      put(&rec, "folder_id", fId)
      put(&rec, "created_at", created.map(stamp))
      put(&rec, "modified_at", modified.map(stamp))
      matched.append(Row(modDate: modified ?? created ?? .distantPast, record: rec))
    }
  }
  matched.sort { $0.modDate > $1.modDate }
  return [
    "notes": matched.prefix(limit).map(\.record),
    "more": matched.count > limit,
    "source": "apple_events"
  ]
}

func notesGetAppleEvents(_ noteRef: String) throws -> [String: Any] {
  let source = """
    on arden_run(noteId)
      tell application id "com.apple.Notes"
        set n to note id noteId
        set fName to ""
        set fId to ""
        try
          set c to container of n
          set fName to name of c
          set fId to id of c
        end try
        set isLocked to "0"
        try
          if password protected of n then set isLocked to "1"
        end try
        set bodyVal to ""
        if isLocked is "0" then
          set bodyVal to body of n
        end if
        return {id of n, name of n, fName, fId, creation date of n, modification date of n, isLocked, bodyVal}
      end tell
    end arden_run
    """
  let result = try runAppleScriptSubroutine(
    source: source,
    args: [noteRef],
    appName: "Notes",
    bundleId: "com.apple.Notes",
    notFoundMessage: "No note has this id. Search again with `arden-apple notes list` and use the id it returns."
  )
  let id = result.atIndex(1)?.stringValue ?? noteRef
  let title = result.atIndex(2)?.stringValue ?? ""
  let fName = result.atIndex(3)?.stringValue
  let fId = result.atIndex(4)?.stringValue
  let created = result.atIndex(5)?.dateValue
  let modified = result.atIndex(6)?.dateValue
  let locked = (result.atIndex(7)?.stringValue ?? "0") == "1"

  var record: [String: Any] = [
    "id": id,
    "title": title,
    "locked": locked,
    "source": "apple_events"
  ]
  put(&record, "folder", fName)
  put(&record, "folder_id", fId)
  put(&record, "created_at", created.map(stamp))
  put(&record, "modified_at", modified.map(stamp))
  if !locked {
    let rawHtml = result.atIndex(8)?.stringValue ?? ""
    let plain = stripHtmlToPlainText(rawHtml)
    let (capped, truncated) = truncateUtf8(plain, maxBytes: 512 * 1024)
    record["body"] = capped
    if truncated { record["truncated"] = true }
  }
  return record
}

func noteWriteRecord(from result: NSAppleEventDescriptor) -> [String: Any] {
  var record: [String: Any] = [
    "id": result.atIndex(1)?.stringValue ?? "",
    "title": result.atIndex(2)?.stringValue ?? ""
  ]
  put(&record, "folder", result.atIndex(3)?.stringValue)
  put(&record, "created_at", result.atIndex(4)?.dateValue.map(stamp))
  put(&record, "modified_at", result.atIndex(5)?.dateValue.map(stamp))
  return record
}

func notesCreateAppleEvents(_ arguments: Arguments) throws -> [String: Any] {
  let title = try arguments.required("title")
  let body = try arguments.required("body")
  let format = try notesFormat(arguments)
  let folderId = arguments.value("folder") ?? ""
  let bodyHtml = format == "html" ? body : plainTextToHtml(body)
  let fullHtml = "<h1>\(escapeHtml(title))</h1>\(bodyHtml)"

  let source = """
    on arden_run(folderId, htmlBody)
      tell application id "com.apple.Notes"
        if folderId is "" then
          try
            set targetFolder to default folder of default account
          on error
            set targetFolder to folder 1 of default account
          end try
        else
          set targetFolder to folder id folderId
        end if
        set newNote to make new note at targetFolder with properties {body: htmlBody}
        set fName to ""
        try
          set fName to name of container of newNote
        end try
        return {id of newNote, name of newNote, fName, creation date of newNote, modification date of newNote}
      end tell
    end arden_run
    """
  let result = try runAppleScriptSubroutine(
    source: source,
    args: [folderId, fullHtml],
    appName: "Notes",
    bundleId: "com.apple.Notes",
    notFoundMessage: "No notes folder has this id. Check `arden-apple notes folders` and use the id it returns."
  )
  return noteWriteRecord(from: result)
}

func notesAppendAppleEvents(_ arguments: Arguments) throws -> [String: Any] {
  let noteRef = try arguments.subject("note id")
  let body = try arguments.required("body")
  let format = try notesFormat(arguments)
  let appendHtml = format == "html" ? body : plainTextToHtml(body)

  let source = """
    on arden_run(noteId, appendHtml)
      tell application id "com.apple.Notes"
        set targetNote to note id noteId
        try
          if password protected of targetNote then
            error "This note is locked." number -10001
          end if
        end try
        set currentBody to body of targetNote
        set body of targetNote to currentBody & "<div><br></div>" & appendHtml
        set fName to ""
        try
          set fName to name of container of targetNote
        end try
        return {id of targetNote, name of targetNote, fName, creation date of targetNote, modification date of targetNote}
      end tell
    end arden_run
    """
  let result = try runAppleScriptSubroutine(
    source: source,
    args: [noteRef, appendHtml],
    appName: "Notes",
    bundleId: "com.apple.Notes",
    notFoundMessage: "No note has this id. Search again with `arden-apple notes list` and use the id it returns."
  )
  return noteWriteRecord(from: result)
}

func notesUpdateAppleEvents(_ arguments: Arguments) throws -> [String: Any] {
  let noteRef = try arguments.subject("note id")
  let body = try arguments.required("body")
  let format = try notesFormat(arguments)
  let explicitTitle = arguments.value("title")
  if let explicitTitle = explicitTitle, explicitTitle.isEmpty {
    throw Failure(code: "usage", message: "--title cannot be empty.")
  }

  let bodyHtml = format == "html" ? body : plainTextToHtml(body)
  let fullHtml: String
  if let newTitle = explicitTitle {
    fullHtml = "<h1>\(escapeHtml(newTitle))</h1>\(bodyHtml)"
  } else if format == "plain" {
    let readTitleSource = """
      on arden_run(noteId)
        tell application id "com.apple.Notes"
          set targetNote to note id noteId
          try
            if password protected of targetNote then
              error "This note is locked." number -10001
            end if
          end try
          return name of targetNote
        end tell
      end arden_run
      """
    let titleDesc = try runAppleScriptSubroutine(
      source: readTitleSource,
      args: [noteRef],
      appName: "Notes",
      bundleId: "com.apple.Notes",
      notFoundMessage: "No note has this id. Search again with `arden-apple notes list` and use the id it returns."
    )
    let existingTitle = titleDesc.stringValue ?? ""
    fullHtml = existingTitle.isEmpty ? bodyHtml : "<h1>\(escapeHtml(existingTitle))</h1>\(bodyHtml)"
  } else {
    fullHtml = bodyHtml
  }

  let source = """
    on arden_run(noteId, htmlBody)
      tell application id "com.apple.Notes"
        set targetNote to note id noteId
        try
          if password protected of targetNote then
            error "This note is locked." number -10001
          end if
        end try
        set body of targetNote to htmlBody
        set fName to ""
        try
          set fName to name of container of targetNote
        end try
        return {id of targetNote, name of targetNote, fName, creation date of targetNote, modification date of targetNote}
      end tell
    end arden_run
    """
  let result = try runAppleScriptSubroutine(
    source: source,
    args: [noteRef, fullHtml],
    appName: "Notes",
    bundleId: "com.apple.Notes",
    notFoundMessage: "No note has this id. Search again with `arden-apple notes list` and use the id it returns."
  )
  return noteWriteRecord(from: result)
}

func withNotesReadFallback<T>(_ sqliteAction: () throws -> T, fallback: () throws -> T) throws -> T {
  do {
    return try sqliteAction()
  } catch let failure as Failure where failure.code == "full_disk_access_required" {
    let automation = probeAutomation("com.apple.Notes")
    guard automation != "denied" else { throw notesAccessFailure() }
    do {
      return try fallback()
    } catch let fallbackFailure as Failure
      where fallbackFailure.code == "automation_denied"
        || fallbackFailure.code == "automation_not_asked"
    {
      throw notesAccessFailure()
    }
  }
}

func runNotes(_ verb: String, _ arguments: Arguments) throws -> Any {
  switch verb {
  case "folders":
    return try withNotesReadFallback({ try notesFoldersSQLite() }, fallback: { try notesFoldersAppleEvents() })
  case "list":
    return try withNotesReadFallback({ try notesListSQLite(arguments) }, fallback: { try notesListAppleEvents(arguments) })
  case "get":
    let noteRef = try arguments.subject("note id")
    return try withNotesReadFallback({ try notesGetSQLite(noteRef) }, fallback: { try notesGetAppleEvents(noteRef) })
  case "create":
    return try notesCreateAppleEvents(arguments)
  case "append":
    return try notesAppendAppleEvents(arguments)
  case "update":
    return try notesUpdateAppleEvents(arguments)
  default:
    throw Failure(code: "usage", message: "Unknown notes verb \(verb).")
  }
}

// MARK: Messages

func appleMessageDateNs(_ raw: Int64?) -> Int64? {
  guard let raw = raw, raw != 0 else { return nil }
  if abs(raw) > 1_000_000_000_000 {
    return raw
  }
  let (ns, overflow) = raw.multipliedReportingOverflow(by: 1_000_000_000)
  return overflow ? nil : ns
}

func stampMessageDate(_ raw: Int64?) -> String? {
  guard let ns = appleMessageDateNs(raw) else { return nil }
  var wholeSec = ns / 1_000_000_000
  var remNs = ns % 1_000_000_000
  if remNs < 0 {
    wholeSec -= 1
    remNs += 1_000_000_000
  }
  let base = stamp(Date(timeIntervalSinceReferenceDate: Double(wholeSec)))
  guard remNs > 0 else { return base }
  let padded = String(format: "%09lld", remNs)
  var trimmed = padded
  while trimmed.count > 3 && trimmed.hasSuffix("0") {
    trimmed.removeLast()
  }
  if let tIndex = base.firstIndex(of: "T"),
    let tzIndex = base[tIndex...].firstIndex(where: { $0 == "Z" || $0 == "+" || $0 == "-" })
  {
    return "\(base[..<tzIndex]).\(trimmed)\(base[tzIndex...])"
  }
  return base
}

let MESSAGE_DATE_NS_EXPR =
  "(CASE WHEN ABS(COALESCE(m.date, 0)) > 1000000000000 THEN m.date ELSE COALESCE(m.date, 0) * 1000000000 END)"

func resolveMessageText(text: String?, attributedBody: Data?) -> String {
  if let text = text {
    let cleaned = text.replacingOccurrences(of: "\u{FFFC}", with: "")
    if !cleaned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return cleaned
    }
  }
  if let blob = attributedBody, let decoded = decodeTypedstreamText(blob) {
    return decoded
  }
  return ""
}

func reactionInfo(type: Int64, targetGuid: String?, emoji: String?) -> [String: Any]? {
  guard type != 0 else { return nil }
  let removed = type >= 3000 && type < 4000
  let normalized = removed ? type - 1000 : type
  let kind: String
  switch normalized {
  case 2000: kind = "loved"
  case 2001: kind = "liked"
  case 2002: kind = "disliked"
  case 2003: kind = "laughed"
  case 2004: kind = "emphasized"
  case 2005: kind = "questioned"
  case 2006: kind = "emoji"
  default: kind = "other(\(type))"
  }
  var info: [String: Any] = ["type": kind, "removed": removed]
  put(&info, "target_guid", targetGuid)
  put(&info, "emoji", emoji)
  return info
}

struct PassiveContactLookup {
  private var byEmail: [String: String] = [:]
  private var byPhoneDigits: [String: String] = [:]
  private var byLast10Digits: [String: String] = [:]

  static func shouldLoad(modes: [String: AppMode]?) -> Bool {
    guard let modes = modes else { return true }
    return allowsOperation(app: "contacts", readOnly: true, modes: modes)
  }

  /// Reads Contacts only when Contacts mode allows reading and macOS access is already authorized;
  /// never prompts for access.
  static func loadIfAuthorized(modes: [String: AppMode]? = nil) -> PassiveContactLookup {
    guard shouldLoad(modes: modes) else {
      return PassiveContactLookup()
    }
    guard CNContactStore.authorizationStatus(for: .contacts).rawValue == 3 else {
      return PassiveContactLookup()
    }
    var lookup = PassiveContactLookup()
    let keys: [CNKeyDescriptor] = [
      CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
      CNContactEmailAddressesKey as CNKeyDescriptor,
      CNContactPhoneNumbersKey as CNKeyDescriptor
    ]
    let request = CNContactFetchRequest(keysToFetch: keys)
    try? contactStore.enumerateContacts(with: request) { contact, _ in
      guard let fullName = CNContactFormatter.string(from: contact, style: .fullName), !fullName.isEmpty else {
        return
      }
      for entry in contact.emailAddresses {
        let key = (entry.value as String).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if !key.isEmpty && lookup.byEmail[key] == nil { lookup.byEmail[key] = fullName }
      }
      for entry in contact.phoneNumbers {
        let digits = entry.value.stringValue.filter(\.isNumber)
        if !digits.isEmpty {
          if lookup.byPhoneDigits[digits] == nil { lookup.byPhoneDigits[digits] = fullName }
          if digits.count >= 10 {
            let tail = String(digits.suffix(10))
            if lookup.byLast10Digits[tail] == nil { lookup.byLast10Digits[tail] = fullName }
          }
        }
      }
    }
    return lookup
  }

  func name(for handle: String?) -> String? {
    guard let raw = handle?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return nil
    }
    if raw.contains("@") {
      return byEmail[raw.lowercased()]
    }
    let digits = raw.filter(\.isNumber)
    guard !digits.isEmpty else { return nil }
    if let exact = byPhoneDigits[digits] { return exact }
    if digits.count >= 10, let tail = byLast10Digits[String(digits.suffix(10))] { return tail }
    return nil
  }
}

func chatParticipants(_ db: OpaquePointer, chatRowId: Int64) throws -> [String] {
  var handles: [String] = []
  let sql = """
    SELECT h.id
    FROM chat_handle_join chj
    JOIN handle h ON h.ROWID = chj.handle_id
    WHERE chj.chat_id = ?1
    ORDER BY h.ROWID ASC;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, chatRowId)
  while try stepStmt(db, stmt) {
    if let id = colText(stmt, 0), !id.isEmpty {
      handles.append(id)
    }
  }
  return handles
}

func resolveChatDisplayName(
  displayName: String?,
  chatIdentifier: String?,
  handles: [String],
  contacts: PassiveContactLookup
) -> String {
  if let name = displayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
    return name
  }
  if !handles.isEmpty {
    return handles.map { contacts.name(for: $0) ?? $0 }.joined(separator: ", ")
  }
  if let identifier = chatIdentifier, !identifier.isEmpty {
    return contacts.name(for: identifier) ?? identifier
  }
  return ""
}

func messageAttachments(_ db: OpaquePointer, messageRowId: Int64) throws -> [[String: Any]] {
  var items: [[String: Any]] = []
  let sql = """
    SELECT a.transfer_name, a.filename, a.mime_type, a.total_bytes
    FROM message_attachment_join maj
    JOIN attachment a ON a.ROWID = maj.attachment_id
    WHERE maj.message_id = ?1;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, messageRowId)
  while try stepStmt(db, stmt) {
    let transfer = colText(stmt, 0)
    let rawPath = colText(stmt, 1)
    let filename = (transfer != nil && !transfer!.isEmpty)
      ? transfer!
      : rawPath.map { URL(fileURLWithPath: $0).lastPathComponent } ?? ""
    var item: [String: Any] = [:]
    put(&item, "filename", filename)
    put(&item, "mime_type", colText(stmt, 2))
    if let bytes = colInt64(stmt, 3), bytes > 0 { item["total_bytes"] = bytes }
    items.append(item)
  }
  return items
}

func messagesChats(_ arguments: Arguments, modes: [String: AppMode]? = nil) throws -> [String: Any] {
  let db = try openReadOnlySQLite(path: messagesDbPath(), appLabel: "Apple Messages")
  defer { sqlite3_close_v2(db) }
  let limit = try arguments.limit(default: 30, most: 100)
  let query = arguments.value("query")
  let contacts = PassiveContactLookup.loadIfAuthorized(modes: modes)

  let sql = """
    SELECT
      c.ROWID,
      c.guid,
      c.chat_identifier,
      c.display_name,
      c.service_name,
      c.style,
      MAX(m.date) AS last_date,
      MAX(m.ROWID) AS last_msg_id
    FROM chat c
    LEFT JOIN chat_message_join cmj ON cmj.chat_id = c.ROWID
    LEFT JOIN message m ON m.ROWID = cmj.message_id AND m.item_type = 0
    GROUP BY c.ROWID
    ORDER BY COALESCE(last_date, 0) DESC, c.ROWID DESC;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }

  let previewStmt = try prepareStmt(db, "SELECT text, attributedBody FROM message WHERE ROWID = ?1 LIMIT 1;")
  defer { sqlite3_finalize(previewStmt) }

  var chats: [[String: Any]] = []
  var hasMore = false

  while try stepStmt(db, stmt) {
    guard let rowId = colInt64(stmt, 0), let guid = colText(stmt, 1), !guid.isEmpty else { continue }
    let chatIdentifier = colText(stmt, 2)
    let displayName = colText(stmt, 3)
    let serviceName = colText(stmt, 4)
    let style = colInt64(stmt, 5) ?? 45
    let lastMessageAt = stampMessageDate(colInt64(stmt, 6))
    let lastMsgId = colInt64(stmt, 7)

    let handles = try chatParticipants(db, chatRowId: rowId)
    let participantNames = handles.map { contacts.name(for: $0) }
    let resolvedName = resolveChatDisplayName(
      displayName: displayName,
      chatIdentifier: chatIdentifier,
      handles: handles,
      contacts: contacts
    )
    let isGroup = style == 43 || guid.contains(";+;") || handles.count > 1

    if let query = query, !query.isEmpty {
      let haystack: [String?] = [resolvedName, displayName, guid, chatIdentifier] + handles + participantNames
      guard matches(query, haystack) else { continue }
    }

    if chats.count >= limit {
      hasMore = true
      break
    }

    var preview: String? = nil
    if let msgId = lastMsgId {
      sqlite3_reset(previewStmt)
      sqlite3_clear_bindings(previewStmt)
      bindInt64(previewStmt, 1, msgId)
      if try stepStmt(db, previewStmt) {
        let resolved = resolveMessageText(
          text: colText(previewStmt, 0),
          attributedBody: colBlob(previewStmt, 1)
        )
        if !resolved.isEmpty {
          preview = String(resolved.prefix(160))
        }
      }
    }

    let participants: [[String: Any]] = handles.map { handle in
      var entry: [String: Any] = ["handle": handle]
      put(&entry, "name", contacts.name(for: handle))
      return entry
    }

    var record: [String: Any] = [
      "chat_ref": guid,
      "name": resolvedName,
      "is_group": isGroup,
      "participants": participants
    ]
    put(&record, "service", serviceName)
    put(&record, "last_message_at", lastMessageAt)
    put(&record, "last_message_preview", preview)
    chats.append(record)
  }

  return ["chats": chats, "more": hasMore]
}

func messagesRead(_ arguments: Arguments, modes: [String: AppMode]? = nil) throws -> [String: Any] {
  let chatRef = try arguments.subject("chat id")
  let limit = try arguments.limit(default: 50, most: 200)
  let before = try arguments.value("before").map { try parseMoment($0, option: "before") }
  let beforeRowId: Int64?
  if let text = arguments.value("before-rowid") {
    guard let value = Int64(text), value > 0 else {
      throw Failure(code: "usage", message: "--before-rowid must be a positive integer.")
    }
    beforeRowId = value
  } else {
    beforeRowId = nil
  }

  let db = try openReadOnlySQLite(path: messagesDbPath(), appLabel: "Apple Messages")
  defer { sqlite3_close_v2(db) }
  let contacts = PassiveContactLookup.loadIfAuthorized(modes: modes)
  let msgCols = try tableColumns(db, table: "message")
  let emojiExpr = msgCols.contains("associated_message_emoji") ? "m.associated_message_emoji" : "NULL"

  let chatStmt = try prepareStmt(
    db, "SELECT ROWID, chat_identifier, display_name, style FROM chat WHERE guid = ?1 LIMIT 1;")
  defer { sqlite3_finalize(chatStmt) }
  bindText(chatStmt, 1, chatRef)
  guard try stepStmt(db, chatStmt), let chatRowId = colInt64(chatStmt, 0) else {
    throw Failure(
      code: "not_found",
      message: "No chat has this id. Search again with `arden-apple messages chats` and use the chat_ref it returns."
    )
  }
  let chatIdentifier = colText(chatStmt, 1)
  let displayName = colText(chatStmt, 2)
  let style = colInt64(chatStmt, 3) ?? 45
  let handles = try chatParticipants(db, chatRowId: chatRowId)
  let chatName = resolveChatDisplayName(
    displayName: displayName,
    chatIdentifier: chatIdentifier,
    handles: handles,
    contacts: contacts
  )
  let isGroup = style == 43 || chatRef.contains(";+;") || handles.count > 1

  var extraWhere: [String] = []
  var extraBinds: [Int64] = []
  if let anchorRowId = beforeRowId {
    let anchorStmt = try prepareStmt(db, "SELECT m.date FROM message m WHERE m.ROWID = ?1 LIMIT 1;")
    defer { sqlite3_finalize(anchorStmt) }
    bindInt64(anchorStmt, 1, anchorRowId)
    if try stepStmt(db, anchorStmt) {
      let anchorNs = appleMessageDateNs(colInt64(anchorStmt, 0)) ?? 0
      let nsIdx = extraBinds.count + 3
      extraBinds.append(anchorNs)
      let rowIdx = extraBinds.count + 3
      extraBinds.append(anchorRowId)
      extraWhere.append("(\(MESSAGE_DATE_NS_EXPR) < ?\(nsIdx) OR (\(MESSAGE_DATE_NS_EXPR) = ?\(nsIdx) AND m.ROWID < ?\(rowIdx)))")
      if let before = before, abs(before.referenceNanoseconds - anchorNs) >= 1_000_000_000 {
        let beforeIdx = extraBinds.count + 3
        extraBinds.append(before.referenceNanoseconds)
        extraWhere.append("\(MESSAGE_DATE_NS_EXPR) < ?\(beforeIdx)")
      }
    } else if let before = before {
      let nsIdx = extraBinds.count + 3
      extraBinds.append(before.referenceNanoseconds)
      let rowIdx = extraBinds.count + 3
      extraBinds.append(anchorRowId)
      extraWhere.append("(\(MESSAGE_DATE_NS_EXPR) < ?\(nsIdx) OR (\(MESSAGE_DATE_NS_EXPR) = ?\(nsIdx) AND m.ROWID < ?\(rowIdx)))")
    } else {
      let rowIdx = extraBinds.count + 3
      extraBinds.append(anchorRowId)
      extraWhere.append("m.ROWID < ?\(rowIdx)")
    }
  } else if let before = before {
    let nsIdx = extraBinds.count + 3
    extraBinds.append(before.referenceNanoseconds)
    extraWhere.append("\(MESSAGE_DATE_NS_EXPR) < ?\(nsIdx)")
  }

  let beforeClause = extraWhere.isEmpty ? "" : "AND " + extraWhere.joined(separator: " AND ")
  let sql = """
    SELECT
      m.ROWID,
      m.guid,
      m.text,
      m.attributedBody,
      m.date,
      m.is_from_me,
      m.associated_message_type,
      m.associated_message_guid,
      \(emojiExpr),
      h.id,
      (SELECT COUNT(*) FROM message_attachment_join maj WHERE maj.message_id = m.ROWID) AS attachments_count
    FROM chat_message_join cmj
    JOIN message m ON m.ROWID = cmj.message_id
    LEFT JOIN handle h ON h.ROWID = m.handle_id
    WHERE cmj.chat_id = ?1
      AND m.item_type = 0
      \(beforeClause)
    ORDER BY \(MESSAGE_DATE_NS_EXPR) DESC, m.ROWID DESC
    LIMIT ?2;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, chatRowId)
  bindInt64(stmt, 2, Int64(limit + 1))
  for (offset, value) in extraBinds.enumerated() {
    bindInt64(stmt, Int32(offset + 3), value)
  }

  var rows: [[String: Any]] = []
  while try stepStmt(db, stmt) {
    guard let rowId = colInt64(stmt, 0) else { continue }
    let guid = colText(stmt, 1) ?? ""
    let text = resolveMessageText(text: colText(stmt, 2), attributedBody: colBlob(stmt, 3))
    let timestamp = stampMessageDate(colInt64(stmt, 4))
    let isFromMe = (colInt64(stmt, 5) ?? 0) != 0
    let assocType = colInt64(stmt, 6) ?? 0
    let assocGuid = colText(stmt, 7)
    let assocEmoji = colText(stmt, 8)
    let handleId = colText(stmt, 9)
    let attachmentsCount = Int(colInt64(stmt, 10) ?? 0)

    var record: [String: Any] = [
      "rowid": rowId,
      "guid": guid,
      "sender": isFromMe ? "me" : (handleId ?? ""),
      "is_from_me": isFromMe,
      "text": text,
      "attachments_count": attachmentsCount
    ]
    if !isFromMe {
      put(&record, "sender_name", contacts.name(for: handleId))
    }
    put(&record, "timestamp", timestamp)
    if attachmentsCount > 0 {
      record["attachments"] = try messageAttachments(db, messageRowId: rowId)
    }
    if let reaction = reactionInfo(type: assocType, targetGuid: assocGuid, emoji: assocEmoji) {
      record["reaction"] = reaction
    }
    rows.append(record)
  }

  let hasMore = rows.count > limit
  let page = Array(rows.prefix(limit).reversed())
  var response: [String: Any] = [
    "chat_ref": chatRef,
    "name": chatName,
    "is_group": isGroup,
    "messages": page,
    "more": hasMore
  ]
  if hasMore, let oldestRowId = page.first?["rowid"] as? Int64 {
    response["next_before_rowid"] = oldestRowId
  }
  return response
}

func messagesSearch(_ arguments: Arguments, modes: [String: AppMode]? = nil) throws -> [String: Any] {
  let query = try arguments.subject("search query")
  let limit = try arguments.limit(default: 30, most: 100)
  let chatRef = arguments.value("chat")
  let fromMoment = try arguments.value("from").map { try parseMoment($0, option: "from") }
  let toMoment = try arguments.value("to").map { try parseMoment($0, option: "to") }

  let db = try openReadOnlySQLite(path: messagesDbPath(), appLabel: "Apple Messages")
  defer { sqlite3_close_v2(db) }
  let contacts = PassiveContactLookup.loadIfAuthorized(modes: modes)

  var whereParts = ["m.item_type = 0", "COALESCE(m.associated_message_type, 0) = 0"]
  var bindValues: [Int64] = []

  if let chatRef = chatRef, !chatRef.isEmpty {
    let checkStmt = try prepareStmt(db, "SELECT ROWID FROM chat WHERE guid = ?1 LIMIT 1;")
    defer { sqlite3_finalize(checkStmt) }
    bindText(checkStmt, 1, chatRef)
    guard try stepStmt(db, checkStmt), let chatRowId = colInt64(checkStmt, 0) else {
      throw Failure(
        code: "not_found",
        message: "No chat has this id. Search again with `arden-apple messages chats` and use the chat_ref it returns."
      )
    }
    bindValues.append(chatRowId)
    whereParts.append("cmj.chat_id = ?\(bindValues.count)")
  }

  if let fromMoment = fromMoment {
    bindValues.append(fromMoment.referenceNanoseconds)
    whereParts.append("\(MESSAGE_DATE_NS_EXPR) >= ?\(bindValues.count)")
  }
  if let toMoment = toMoment {
    let endNs: Int64
    if toMoment.dayOnly {
      let end = calendar.date(byAdding: .day, value: 1, to: toMoment.date) ?? toMoment.date
      endNs = referenceNanoseconds(wholeSeconds: Int64(end.timeIntervalSinceReferenceDate.rounded()), subsecondNanoseconds: 0)
    } else {
      endNs = toMoment.referenceNanoseconds
    }
    bindValues.append(endNs)
    whereParts.append("\(MESSAGE_DATE_NS_EXPR) < ?\(bindValues.count)")
  }

  let sql = """
    SELECT
      m.ROWID,
      m.guid,
      m.text,
      m.attributedBody,
      m.date,
      m.is_from_me,
      h.id,
      c.ROWID,
      c.guid,
      c.chat_identifier,
      c.display_name,
      c.style,
      (SELECT COUNT(*) FROM message_attachment_join maj WHERE maj.message_id = m.ROWID) AS attachments_count
    FROM message m
    LEFT JOIN handle h ON h.ROWID = m.handle_id
    LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
    LEFT JOIN chat c ON c.ROWID = cmj.chat_id
    WHERE \(whereParts.joined(separator: " AND "))
    ORDER BY \(MESSAGE_DATE_NS_EXPR) DESC, m.ROWID DESC;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  for (offset, val) in bindValues.enumerated() {
    bindInt64(stmt, Int32(offset + 1), val)
  }

  var chatNameCache: [Int64: String] = [:]
  var found: [[String: Any]] = []
  var hasMore = false
  var scanned = 0
  let maxScanRows = 50_000

  while try stepStmt(db, stmt) {
    scanned += 1
    if scanned > maxScanRows { break }
    let text = resolveMessageText(text: colText(stmt, 2), attributedBody: colBlob(stmt, 3))
    guard !text.isEmpty, matches(query, [text]) else { continue }

    if found.count >= limit {
      hasMore = true
      break
    }

    guard let rowId = colInt64(stmt, 0) else { continue }
    let guid = colText(stmt, 1) ?? ""
    let timestamp = stampMessageDate(colInt64(stmt, 4))
    let isFromMe = (colInt64(stmt, 5) ?? 0) != 0
    let handleId = colText(stmt, 6)
    let cRowId = colInt64(stmt, 7)
    let cGuid = colText(stmt, 8)
    let cIdentifier = colText(stmt, 9)
    let cDisplay = colText(stmt, 10)
    let cStyle = colInt64(stmt, 11) ?? 45
    let attachmentsCount = Int(colInt64(stmt, 12) ?? 0)

    let resolvedChatName: String
    if let cRowId = cRowId {
      if let cached = chatNameCache[cRowId] {
        resolvedChatName = cached
      } else {
        let handles = try chatParticipants(db, chatRowId: cRowId)
        let computed = resolveChatDisplayName(
          displayName: cDisplay,
          chatIdentifier: cIdentifier,
          handles: handles,
          contacts: contacts
        )
        chatNameCache[cRowId] = computed
        resolvedChatName = computed
      }
    } else {
      resolvedChatName = ""
    }

    var record: [String: Any] = [
      "rowid": rowId,
      "guid": guid,
      "sender": isFromMe ? "me" : (handleId ?? ""),
      "is_from_me": isFromMe,
      "text": text,
      "attachments_count": attachmentsCount,
      "is_group": cStyle == 43 || (cGuid?.contains(";+;") == true)
    ]
    put(&record, "chat_ref", cGuid)
    put(&record, "chat_name", resolvedChatName)
    if !isFromMe {
      put(&record, "sender_name", contacts.name(for: handleId))
    }
    put(&record, "timestamp", timestamp)
    found.append(record)
  }

  return ["query": query, "messages": found, "more": hasMore]
}

func messagesSince(_ arguments: Arguments, modes: [String: AppMode]? = nil) throws -> [String: Any] {
  let isHead = arguments.flags.contains("head")
  let rowIdText = arguments.value("rowid")
  if isHead && rowIdText != nil {
    throw Failure(code: "usage", message: "Use either --head or --rowid, not both.")
  }
  guard isHead || rowIdText != nil else {
    throw Failure(code: "usage", message: "Give either --head or --rowid N.")
  }

  let db = try openReadOnlySQLite(path: messagesDbPath(), appLabel: "Apple Messages")
  defer { sqlite3_close_v2(db) }

  if isHead {
    let stmt = try prepareStmt(db, "SELECT COALESCE(MAX(ROWID), 0) FROM message;")
    defer { sqlite3_finalize(stmt) }
    guard try stepStmt(db, stmt) else {
      throw Failure(code: "failed", message: "SQLite query returned no head row.")
    }
    let headRowId = colInt64(stmt, 0) ?? 0
    return ["head_rowid": headRowId, "messages": [[String: Any]](), "more": false]
  }

  guard let sinceRowId = Int64(rowIdText ?? ""), sinceRowId >= 0 else {
    throw Failure(code: "usage", message: "--rowid must be a non-negative integer.")
  }
  let limit = try arguments.limit(default: 50, most: 200)
  let includeSelf = arguments.flags.contains("include-self")
  let contacts = PassiveContactLookup.loadIfAuthorized(modes: modes)
  let msgCols = try tableColumns(db, table: "message")
  let emojiExpr = msgCols.contains("associated_message_emoji") ? "m.associated_message_emoji" : "NULL"
  let selfFilter = includeSelf ? "" : "AND m.is_from_me = 0"

  let sql = """
    SELECT
      m.ROWID,
      m.guid,
      m.text,
      m.attributedBody,
      m.date,
      m.is_from_me,
      m.associated_message_type,
      m.associated_message_guid,
      \(emojiExpr),
      h.id AS handle_id,
      c.ROWID AS chat_rowid,
      c.guid AS chat_guid,
      c.chat_identifier,
      c.display_name,
      c.style,
      (SELECT COUNT(*) FROM message_attachment_join maj WHERE maj.message_id = m.ROWID) AS attachments_count
    FROM message m
    LEFT JOIN handle h ON m.handle_id = h.ROWID
    LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
    LEFT JOIN chat c ON c.ROWID = cmj.chat_id
    WHERE m.ROWID > ?1
      \(selfFilter)
      AND m.item_type = 0
    ORDER BY m.ROWID ASC;
    """
  let stmt = try prepareStmt(db, sql)
  defer { sqlite3_finalize(stmt) }
  bindInt64(stmt, 1, sinceRowId)

  var chatNameCache: [Int64: String] = [:]
  var seenRowIds: Set<Int64> = []
  var messages: [[String: Any]] = []
  var hasMore = false
  var headRowId = sinceRowId
  var scannedRows = 0
  var lastRowId: Int64? = nil
  let maxScannedRows = max(limit * 20, 1000)

  while try stepStmt(db, stmt) {
    guard let rowId = colInt64(stmt, 0) else { continue }
    if seenRowIds.contains(rowId) { continue }

    if messages.count >= limit {
      hasMore = true
      break
    }

    if let previous = lastRowId, previous != rowId, scannedRows >= maxScannedRows {
      hasMore = true
      break
    }
    lastRowId = rowId
    scannedRows += 1

    let timestamp = stampMessageDate(colInt64(stmt, 4))
    let cGuid = colText(stmt, 11)

    // Skip unrouteable rows (missing chat_ref from LEFT JOIN orphan or missing timestamp when date == 0/NULL),
    // while still advancing headRowId past their ROWID so valid subsequent messages are never blocked.
    guard let chatRef = cGuid, !chatRef.isEmpty, let validTimestamp = timestamp, !validTimestamp.isEmpty else {
      if rowId > headRowId { headRowId = rowId }
      continue
    }

    seenRowIds.insert(rowId)

    let guid = colText(stmt, 1) ?? ""
    let text = resolveMessageText(text: colText(stmt, 2), attributedBody: colBlob(stmt, 3))
    let isFromMe = (colInt64(stmt, 5) ?? 0) != 0
    let assocType = colInt64(stmt, 6) ?? 0
    let assocGuid = colText(stmt, 7)
    let assocEmoji = colText(stmt, 8)
    let handleId = colText(stmt, 9)
    let cRowId = colInt64(stmt, 10)
    let cIdentifier = colText(stmt, 12)
    let cDisplay = colText(stmt, 13)
    let cStyle = colInt64(stmt, 14) ?? 45
    let attachmentsCount = Int(colInt64(stmt, 15) ?? 0)
    let isReaction = assocType != 0

    let resolvedChatName: String
    if let cRowId = cRowId {
      if let cached = chatNameCache[cRowId] {
        resolvedChatName = cached
      } else {
        let handles = try chatParticipants(db, chatRowId: cRowId)
        let computed = resolveChatDisplayName(
          displayName: cDisplay,
          chatIdentifier: cIdentifier,
          handles: handles,
          contacts: contacts
        )
        chatNameCache[cRowId] = computed
        resolvedChatName = computed
      }
    } else {
      resolvedChatName = ""
    }

    var record: [String: Any] = [
      "rowid": rowId,
      "guid": guid,
      "chat_ref": chatRef,
      "is_group": cStyle == 43 || chatRef.contains(";+;"),
      "sender": isFromMe ? "me" : (handleId ?? ""),
      "is_from_me": isFromMe,
      "text": text,
      "timestamp": validTimestamp,
      "attachments_count": attachmentsCount,
      "is_reaction": isReaction,
      "kind": isReaction ? "reaction" : "message"
    ]
    put(&record, "chat_name", resolvedChatName)
    if !isFromMe {
      put(&record, "sender_name", contacts.name(for: handleId))
    }
    if let reaction = reactionInfo(type: assocType, targetGuid: assocGuid, emoji: assocEmoji) {
      record["reaction"] = reaction
    }

    messages.append(record)
    if rowId > headRowId { headRowId = rowId }
  }

  return ["head_rowid": headRowId, "more": hasMore, "messages": messages]
}

func messagesSend(_ arguments: Arguments) throws -> [String: Any] {
  let body = try arguments.required("body")
  let to = arguments.value("to")
  let chatRef = arguments.value("chat")
  let hasTo = to != nil && !to!.isEmpty
  let hasChat = chatRef != nil && !chatRef!.isEmpty
  guard hasTo != hasChat else {
    throw Failure(code: "usage", message: "Provide exactly one of --to or --chat.")
  }
  if let service = arguments.value("service") {
    guard service == "imessage" || service == "sms" else {
      throw Failure(code: "usage", message: "--service is imessage or sms.")
    }
    if hasChat {
      throw Failure(code: "usage", message: "Use --service only with --to, not --chat.")
    }
  }

  if let chatId = chatRef, !chatId.isEmpty {
    let source = """
      on arden_run(chatId, bodyText)
        tell application id "com.apple.MobileSMS"
          set targetChat to text chat id chatId
          send bodyText to targetChat
          return id of targetChat
        end tell
      end arden_run
      """
    _ = try runAppleScriptSubroutine(
      source: source,
      args: [chatId, body],
      appName: "Messages",
      bundleId: "com.apple.MobileSMS",
      notFoundMessage: "No chat has this id. Search again with `arden-apple messages chats` and use the chat_ref it returns."
    )
    return ["sent": true, "chat_ref": chatId, "sent_at": stamp(Date())]
  }

  let recipient = to!
  let service = arguments.value("service") ?? "imessage"
  let source = """
    on arden_run(recipientHandle, bodyText, serviceKind)
      tell application id "com.apple.MobileSMS"
        if serviceKind is "sms" then
          set targetService to 1st account whose service type = SMS
        else
          set targetService to 1st account whose service type = iMessage
        end if
        set targetBuddy to participant recipientHandle of targetService
        send bodyText to targetBuddy
        return recipientHandle
      end tell
    end arden_run
    """
  _ = try runAppleScriptSubroutine(
    source: source,
    args: [recipient, body, service],
    appName: "Messages",
    bundleId: "com.apple.MobileSMS",
    notFoundMessage: "Could not find an active \(service == "sms" ? "SMS" : "iMessage") account or recipient \"\(recipient)\" in Messages."
  )
  return ["sent": true, "to": recipient, "service": service, "sent_at": stamp(Date())]
}

func runMessages(_ verb: String, _ arguments: Arguments, modes: [String: AppMode]? = nil) throws -> Any {
  switch verb {
  case "chats": return try messagesChats(arguments, modes: modes)
  case "read": return try messagesRead(arguments, modes: modes)
  case "search": return try messagesSearch(arguments, modes: modes)
  case "since": return try messagesSince(arguments, modes: modes)
  case "send": return try messagesSend(arguments)
  default:
    throw Failure(code: "usage", message: "Unknown messages verb \(verb).")
  }
}

// MARK: Main

/// Faults in the values. With the word and option checks in `run`, they come before macOS is
/// asked for anything, so a mistyped command never shows the permission prompt.
func checkValues(_ app: String, _ verb: String, _ arguments: Arguments) throws {
  if ["get", "update", "delete", "complete", "search", "append", "read"].contains(verb) {
    let what: String
    switch (app, verb) {
    case ("contacts", "search"): what = "name, email or phone number"
    case ("messages", "search"): what = "search query"
    case ("messages", "read"): what = "chat id"
    case ("notes", _): what = "note id"
    default: what = "id"
    }
    _ = try arguments.subject(what)
  }
  if verb == "create" {
    _ = try arguments.required("title")
    if app == "calendar" { _ = try arguments.required("start") }
    if app == "notes" { _ = try arguments.required("body") }
  }
  if app == "notes" && (verb == "append" || verb == "update") {
    _ = try arguments.required("body")
  }
  if app == "notes" && arguments.value("format") != nil {
    _ = try notesFormat(arguments)
  }
  if app == "messages" && verb == "send" {
    _ = try arguments.required("body")
    let hasTo = !(arguments.value("to") ?? "").isEmpty
    let hasChat = !(arguments.value("chat") ?? "").isEmpty
    guard hasTo != hasChat else {
      throw Failure(code: "usage", message: "Provide exactly one of --to or --chat.")
    }
    if let service = arguments.value("service") {
      guard service == "imessage" || service == "sms" else {
        throw Failure(code: "usage", message: "--service is imessage or sms.")
      }
      if hasChat {
        throw Failure(code: "usage", message: "Use --service only with --to, not --chat.")
      }
    }
  }
  if app == "messages" && verb == "read", let text = arguments.value("before-rowid") {
    guard let value = Int64(text), value > 0 else {
      throw Failure(code: "usage", message: "--before-rowid must be a positive integer.")
    }
  }
  if app == "messages" && verb == "since" {
    let isHead = arguments.flags.contains("head")
    let rowIdText = arguments.value("rowid")
    if isHead && rowIdText != nil {
      throw Failure(code: "usage", message: "Use either --head or --rowid, not both.")
    }
    guard isHead || rowIdText != nil else {
      throw Failure(code: "usage", message: "Give either --head or --rowid N.")
    }
    if let text = rowIdText {
      guard let value = Int64(text), value >= 0 else {
        throw Failure(code: "usage", message: "--rowid must be a non-negative integer.")
      }
    }
  }
  for option in ["from", "to", "start", "end", "due", "due-before", "before"] {
    // Only --due may be empty: on update it clears the due date.
    // On `messages send`, --to is a recipient handle, not a timestamp.
    if app == "messages" && verb == "send" && option == "to" { continue }
    guard let text = arguments.value(option), !(text.isEmpty && option == "due") else { continue }
    _ = try parseMoment(text, option: option)
  }
  if arguments.value("limit") != nil {
    let maxLimit: Int
    switch (app, verb) {
    case ("contacts", _), ("messages", "chats"), ("messages", "search"): maxLimit = 100
    case ("notes", _), ("messages", "read"), ("messages", "since"): maxLimit = 200
    default: maxLimit = 500
    }
    _ = try arguments.limit(default: 1, most: maxLimit)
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
  "contacts": ["search": ["limit"], "get": []],
  "notes": [
    "folders": [],
    "list": ["folder", "query", "limit"],
    "get": [],
    "create": ["title", "body", "folder", "format"],
    "append": ["body", "format"],
    "update": ["title", "body", "format"]
  ],
  "messages": [
    "chats": ["query", "limit"],
    "read": ["before", "before-rowid", "limit"],
    "search": ["chat", "from", "to", "limit"],
    "since": ["head", "rowid", "limit", "include-self"],
    "send": ["to", "chat", "body", "service"]
  ]
]

func dispatchCommand(
  _ app: String,
  _ verb: String,
  _ arguments: Arguments,
  modes: [String: AppMode]? = nil
) throws -> Any {
  try enforceMode(app: app, readOnly: isReadOnlyCommand(app: app, verb: verb), modes: modes)
  switch app {
  case "calendar": return try runCalendar(verb, arguments)
  case "reminders": return try runReminders(verb, arguments)
  case "contacts": return try runContacts(verb, arguments)
  case "notes": return try runNotes(verb, arguments)
  case "messages": return try runMessages(verb, arguments, modes: modes)
  default:
    throw Failure(code: "usage", message: "Unknown app \(app).")
  }
}

// MARK: MCP stdio server

let MCP_WHEN =
  "a day (2026-11-18), a time in this Mac's time zone (2026-11-18T09:30) or a time with an offset (2026-11-18T09:30:00+01:00)"

struct McpToolEntry {
  let name: String
  let app: String
  let readOnly: Bool
  let definition: [String: Any]
}

func mcpToolEntry(
  _ name: String,
  app: String,
  _ title: String,
  _ description: String,
  properties: [String: Any] = [:],
  required: [String] = [],
  readOnly: Bool,
  destructive: Bool = false,
  idempotent: Bool = true,
  openWorld: Bool = false
) -> McpToolEntry {
  var schema: [String: Any] = [
    "type": "object",
    "properties": properties,
    "additionalProperties": false
  ]
  if !required.isEmpty { schema["required"] = required }
  let definition: [String: Any] = [
    "name": name,
    "title": title,
    "description": description,
    "inputSchema": schema,
    "annotations": [
      "title": title,
      "readOnlyHint": readOnly,
      "destructiveHint": destructive,
      "idempotentHint": idempotent,
      "openWorldHint": openWorld
    ]
  ]
  return McpToolEntry(name: name, app: app, readOnly: readOnly, definition: definition)
}

func allMcpTools() -> [McpToolEntry] {
  let str: (String) -> [String: Any] = { ["type": "string", "description": $0] }
  let intRange: (String, Int, Int) -> [String: Any] = {
    ["type": "integer", "minimum": $1, "maximum": $2, "description": $0]
  }
  let boolField: (String) -> [String: Any] = { ["type": "boolean", "description": $0] }
  let strArr: (String) -> [String: Any] = {
    ["type": "array", "items": ["type": "string"], "description": $0]
  }
  let repeatProp: (String) -> [String: Any] = {
    [
      "type": "string",
      "enum": ["daily", "weekly", "monthly", "yearly"],
      "description": "Makes the \($0) repeat: daily, weekly, monthly or yearly."
    ]
  }
  let scopeProp: [String: Any] = [
    "type": "string",
    "enum": ["this", "future"],
    "description":
      "For a repeating event: \"this\" (default) changes only this occurrence; \"future\" changes it and every later one."
  ]
  let priorityProp: [String: Any] = [
    "type": "string",
    "enum": ["none", "low", "medium", "high"],
    "description": "Priority: none, low, medium or high."
  ]
  let noteFormatProp: [String: Any] = [
    "type": "string",
    "enum": ["plain", "html"],
    "description": "Body format: \"plain\" (default) or \"html\"."
  ]
  let messageServiceProp: [String: Any] = [
    "type": "string",
    "enum": ["imessage", "sms"],
    "description": "Service when sending with to: \"imessage\" (default) or \"sms\"."
  ]
  return [
    mcpToolEntry(
      "mac_calendar_list_calendars", app: "calendar", "List Mac Calendars",
      "List the calendars in this Mac's Calendar app across every macOS account (iCloud, Exchange, Google and others).",
      readOnly: true),
    mcpToolEntry(
      "mac_calendar_search", app: "calendar", "Search Mac Calendar",
      "Search or list events in this Mac's Calendar app, soonest first. Covers the next 7 days unless from and to say otherwise.",
      properties: [
        "query": str("Text to find in an event's title, place or notes."),
        "from": str("Start of the window (\(MCP_WHEN)). Defaults to now."),
        "to": str("End of the window (\(MCP_WHEN)). Defaults to 7 days after from."),
        "calendar_ids": strArr("Only these calendars: ids from mac_calendar_list_calendars."),
        "limit": intRange("Most results to return (1-500). Defaults to 50.", 1, 500)
      ],
      readOnly: true),
    mcpToolEntry(
      "mac_calendar_read_event", app: "calendar", "Read Mac Calendar Event",
      "Open one event in this Mac's Calendar app by its event_ref: time, calendar, place, notes, link, alerts, organizer and guests.",
      properties: ["event_ref": str("The event_ref from mac_calendar_search.")],
      required: ["event_ref"], readOnly: true),
    mcpToolEntry(
      "mac_calendar_create_event", app: "calendar", "Create Mac Calendar Event",
      "Create an event in this Mac's Calendar app, in the default calendar unless calendar_id names another.",
      properties: [
        "title": str("The event's title."),
        "start": str("When the event starts (\(MCP_WHEN))."),
        "end": str("When the event ends (\(MCP_WHEN))."),
        "all_day": boolField("true for an all-day event."),
        "calendar_id": str("Target calendar id from mac_calendar_list_calendars."),
        "location": str("Where the event is."),
        "notes": str("Notes for the event."),
        "url": str("A full link, such as https://example.com."),
        "repeat": repeatProp("event"),
        "alert_minutes": intRange("Alert minutes before start (0-40320).", 0, 40_320)
      ],
      required: ["title", "start"], readOnly: false, destructive: false, idempotent: false),
    mcpToolEntry(
      "mac_calendar_edit_event", app: "calendar", "Edit Mac Calendar Event",
      "Change an event in this Mac's Calendar app. Omitted fields stay as they are; empty location, notes or url clears them.",
      properties: [
        "event_ref": str("The event_ref from mac_calendar_search."),
        "title": str("The event's title."),
        "start": str("New start (\(MCP_WHEN))."),
        "end": str("New end (\(MCP_WHEN))."),
        "calendar_id": str("Move the event to this calendar id."),
        "location": str("New place. Empty removes it."),
        "notes": str("New notes. Empty removes them."),
        "url": str("New link. Empty removes it."),
        "scope": scopeProp
      ],
      required: ["event_ref"], readOnly: false, destructive: false, idempotent: true),
    mcpToolEntry(
      "mac_calendar_delete_event", app: "calendar", "Delete Mac Calendar Event",
      "Delete an event from this Mac's Calendar app. Cannot be undone.",
      properties: [
        "event_ref": str("The event_ref from mac_calendar_search."),
        "scope": scopeProp
      ],
      required: ["event_ref"], readOnly: false, destructive: true, idempotent: true),
    mcpToolEntry(
      "mac_reminders_list_lists", app: "reminders", "List Reminders Lists",
      "List the lists in this Mac's Reminders app: id, title, account, writable status, and default.",
      readOnly: true),
    mcpToolEntry(
      "mac_reminders_search", app: "reminders", "Search Reminders",
      "Search or list reminders in this Mac's Reminders app: open ones soonest due first, or finished ones with completed=true.",
      properties: [
        "query": str("Text to find in a reminder's title or notes."),
        "list_ids": strArr("Only these lists: ids from mac_reminders_list_lists."),
        "completed": boolField("true lists finished reminders instead of open ones."),
        "due_before": str("Only reminders due before this (\(MCP_WHEN))."),
        "limit": intRange("Most results to return (1-500). Defaults to 50.", 1, 500)
      ],
      readOnly: true),
    mcpToolEntry(
      "mac_reminders_create", app: "reminders", "Add Reminder",
      "Add a reminder to this Mac's Reminders app, in the default list unless list_id names another.",
      properties: [
        "title": str("The reminder's title."),
        "due": str("When it is due (\(MCP_WHEN))."),
        "list_id": str("Target list id from mac_reminders_list_lists."),
        "notes": str("Notes for the reminder."),
        "priority": priorityProp,
        "url": str("A full link, such as https://example.com."),
        "repeat": repeatProp("reminder (needs due)")
      ],
      required: ["title"], readOnly: false, destructive: false, idempotent: false),
    mcpToolEntry(
      "mac_reminders_edit", app: "reminders", "Edit Reminder",
      "Change a reminder in this Mac's Reminders app. Omitted fields stay as they are; empty due, notes or url clears them.",
      properties: [
        "reminder_ref": str("The reminder_ref from mac_reminders_search."),
        "title": str("The reminder's title."),
        "due": str("New due date or time (\(MCP_WHEN)). Empty removes it."),
        "list_id": str("Move the reminder to this list id."),
        "notes": str("New notes. Empty removes them."),
        "priority": priorityProp,
        "url": str("New link. Empty removes it.")
      ],
      required: ["reminder_ref"], readOnly: false, destructive: false, idempotent: true),
    mcpToolEntry(
      "mac_reminders_complete", app: "reminders", "Complete Reminder",
      "Mark a reminder done in this Mac's Reminders app, or with reopen=true mark it not done again.",
      properties: [
        "reminder_ref": str("The reminder_ref from mac_reminders_search."),
        "reopen": boolField("true marks a finished reminder as not done again.")
      ],
      required: ["reminder_ref"], readOnly: false, destructive: false, idempotent: false),
    mcpToolEntry(
      "mac_reminders_delete", app: "reminders", "Delete Reminder",
      "Delete a reminder from this Mac's Reminders app. Cannot be undone.",
      properties: ["reminder_ref": str("The reminder_ref from mac_reminders_search.")],
      required: ["reminder_ref"], readOnly: false, destructive: true, idempotent: true),
    mcpToolEntry(
      "mac_contacts_search", app: "contacts", "Search Contacts",
      "Look up people in this Mac's Contacts app by name, email address or phone number. Read-only.",
      properties: [
        "query": str("A name, email address or phone number."),
        "limit": intRange("Most results to return (1-100). Defaults to 20.", 1, 100)
      ],
      required: ["query"], readOnly: true),
    mcpToolEntry(
      "mac_contacts_read", app: "contacts", "Read Contact",
      "Open one contact in this Mac's Contacts app by its contact_ref.",
      properties: ["contact_ref": str("The contact_ref from mac_contacts_search.")],
      required: ["contact_ref"], readOnly: true),
    mcpToolEntry(
      "mac_notes_list_folders", app: "notes", "List Mac Notes Folders",
      "List folders in this Mac's Apple Notes app across accounts (excluding Recently Deleted).",
      readOnly: true),
    mcpToolEntry(
      "mac_notes_search", app: "notes", "Search Mac Notes",
      "Search or list notes in this Mac's Apple Notes app, newest modified first. Locked notes omit body and snippet.",
      properties: [
        "query": str("Text to find in a note's title, snippet or body."),
        "folder_id": str("Only notes in this folder id from mac_notes_list_folders."),
        "limit": intRange("Most results to return (1-200). Defaults to 30.", 1, 200)
      ],
      readOnly: true),
    mcpToolEntry(
      "mac_notes_read", app: "notes", "Read Mac Note",
      "Read the full plain-text body and metadata of one note in Apple Notes by its note_ref.",
      properties: ["note_ref": str("The note_ref from mac_notes_search.")],
      required: ["note_ref"], readOnly: true),
    mcpToolEntry(
      "mac_notes_create", app: "notes", "Create Mac Note",
      "Create a new note in this Mac's Apple Notes app, in the default folder unless folder_id names another.",
      properties: [
        "title": str("The note's title."),
        "body": str("The note's body text or HTML."),
        "folder_id": str("Target folder id from mac_notes_list_folders."),
        "format": noteFormatProp
      ],
      required: ["title", "body"], readOnly: false, destructive: false, idempotent: false),
    mcpToolEntry(
      "mac_notes_append", app: "notes", "Append to Mac Note",
      "Append content to the end of an existing unlocked note in Apple Notes.",
      properties: [
        "note_ref": str("The note_ref from mac_notes_search."),
        "body": str("Content to append to the note."),
        "format": noteFormatProp
      ],
      required: ["note_ref", "body"], readOnly: false, destructive: false, idempotent: false),
    mcpToolEntry(
      "mac_notes_edit", app: "notes", "Edit Mac Note",
      "Replace the body (and optionally title) of an existing unlocked note in Apple Notes.",
      properties: [
        "note_ref": str("The note_ref from mac_notes_search."),
        "title": str("Optional new title for the note."),
        "body": str("Replacement body text or HTML."),
        "format": noteFormatProp
      ],
      required: ["note_ref", "body"], readOnly: false, destructive: false, idempotent: true),
    mcpToolEntry(
      "mac_messages_list_chats", app: "messages", "List Mac Message Chats",
      "List recent 1:1 and group conversations in this Mac's Messages app.",
      properties: [
        "query": str("Filter by participant name, handle, chat name or chat_ref."),
        "limit": intRange("Most chats to return (1-100). Defaults to 30.", 1, 100)
      ],
      readOnly: true),
    mcpToolEntry(
      "mac_messages_read_chat", app: "messages", "Read Mac Messages Chat",
      "Read messages in one conversation from this Mac's Messages app, oldest to newest. Use before_rowid (from next_before_rowid or the oldest message's rowid) to page older without skipping messages sent in the same second.",
      properties: [
        "chat_ref": str("The chat_ref from mac_messages_list_chats."),
        "before": str("Only messages sent before this time (\(MCP_WHEN))."),
        "before_rowid": [
          "type": "integer",
          "minimum": 1,
          "description": "Page older messages strictly before this message rowid (pass next_before_rowid from the previous page to avoid skipping same-second rows)."
        ],
        "limit": intRange("Most messages to return (1-200). Defaults to 50.", 1, 200)
      ],
      required: ["chat_ref"], readOnly: true),
    mcpToolEntry(
      "mac_messages_search", app: "messages", "Search Mac Messages",
      "Search message text across chats or within one chat in this Mac's Messages app.",
      properties: [
        "query": str("Text to search for in messages."),
        "chat_ref": str("Optional chat_ref to restrict the search to one conversation."),
        "from": str("Only messages on or after this time (\(MCP_WHEN))."),
        "to": str("Only messages before this time (\(MCP_WHEN))."),
        "limit": intRange("Most messages to return (1-100). Defaults to 30.", 1, 100)
      ],
      required: ["query"], readOnly: true),
    mcpToolEntry(
      "mac_messages_send", app: "messages", "Send Mac Message",
      "Send an iMessage or SMS from this Mac's Messages app to a recipient handle (to) or an existing thread (chat_ref). Cannot be undone.",
      properties: [
        "body": str("Message text to send."),
        "to": str("Recipient phone number or email address. Provide either to or chat_ref."),
        "chat_ref": str("Existing chat_ref from mac_messages_list_chats. Provide either to or chat_ref."),
        "service": messageServiceProp
      ],
      required: ["body"], readOnly: false, destructive: true, idempotent: false, openWorld: true)
  ]
}

func mcpToolsList(modes: [String: AppMode]) -> [[String: Any]] {
  allMcpTools()
    .filter { allowsOperation(app: $0.app, readOnly: $0.readOnly, modes: modes) }
    .map(\.definition)
}

func mcpToolErrorWords(_ message: String) -> String {
  var text = message
  let commands: [(String, String)] = [
    ("`arden-apple calendar list`", "mac_calendar_list_calendars"),
    ("`arden-apple calendar events`", "mac_calendar_search"),
    ("`arden-apple reminders lists`", "mac_reminders_list_lists"),
    ("`arden-apple reminders list`", "mac_reminders_search"),
    ("`arden-apple contacts search`", "mac_contacts_search"),
    ("`arden-apple notes folders`", "mac_notes_list_folders"),
    ("`arden-apple notes list`", "mac_notes_search"),
    ("`arden-apple messages chats`", "mac_messages_list_chats")
  ]
  for (from, to) in commands { text = text.replacingOccurrences(of: from, with: to) }
  let flags: [(String, String)] = [
    ("--calendar", "calendar_id"), ("--list", "list_id"), ("--all-day", "all_day"),
    ("--due-before", "due_before"), ("--before-rowid", "before_rowid"),
    ("--alert", "alert_minutes"), ("--span", "scope"),
    ("--undo", "reopen"), ("--folder", "folder_id"), ("--chat", "chat_ref"), ("--", "")
  ]
  for (from, to) in flags { text = text.replacingOccurrences(of: from, with: to) }
  return text
}

func mcpOpt(_ args: [String: Any], _ key: String, flag: String, into tokens: inout [String]) {
  guard let raw = args[key] else { return }
  if let text = raw as? String {
    tokens.append(contentsOf: ["--\(flag)", text])
  } else if let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
    tokens.append(contentsOf: ["--\(flag)", number.stringValue])
  }
}

func mcpFlag(_ args: [String: Any], _ key: String, flag: String, into tokens: inout [String]) {
  if let bool = args[key] as? Bool, bool { tokens.append("--\(flag)") }
}

func mcpArray(_ args: [String: Any], _ key: String, flag: String, into tokens: inout [String]) {
  if let list = args[key] as? [String] {
    for item in list { tokens.append(contentsOf: ["--\(flag)", item]) }
  }
}

func mcpSubject(_ args: [String: Any], _ key: String, what: String) throws -> String {
  guard let value = args[key] as? String, !value.isEmpty else {
    throw Failure(code: "usage", message: "\(key) is required.")
  }
  guard !value.hasPrefix("-") else {
    throw Failure(code: "usage", message: "\(what) cannot start with a dash.")
  }
  return value
}

func runMcpToolCall(
  _ name: String,
  _ args: [String: Any],
  modes: [String: AppMode]
) throws -> (Any, String?) {
  guard let entry = allMcpTools().first(where: { $0.name == name }) else {
    throw Failure(code: "usage", message: "Unknown tool: \(name)")
  }
  try enforceMode(app: entry.app, readOnly: entry.readOnly, modes: modes)

  var tokens: [String] = []
  var wrapKey: String? = nil
  switch name {
  case "mac_calendar_list_calendars":
    tokens = ["calendar", "list"]
    wrapKey = "calendars"
  case "mac_calendar_search":
    tokens = ["calendar", "events"]
    mcpOpt(args, "from", flag: "from", into: &tokens)
    mcpOpt(args, "to", flag: "to", into: &tokens)
    mcpArray(args, "calendar_ids", flag: "calendar", into: &tokens)
    mcpOpt(args, "query", flag: "query", into: &tokens)
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_calendar_read_event":
    tokens = ["calendar", "get", try mcpSubject(args, "event_ref", what: "event_ref")]
  case "mac_calendar_create_event":
    if let allDay = args["all_day"] as? Bool, allDay {
      let start = args["start"] as? String ?? ""
      let end = args["end"] as? String
      let isDay: (String) -> Bool = {
        $0.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil
      }
      if !isDay(start) || (end != nil && !isDay(end!)) {
        throw Failure(
          code: "usage", message: "With all_day, give start and end as days, such as 2026-11-18.")
      }
    }
    tokens = ["calendar", "create"]
    mcpOpt(args, "title", flag: "title", into: &tokens)
    mcpOpt(args, "start", flag: "start", into: &tokens)
    mcpOpt(args, "end", flag: "end", into: &tokens)
    mcpFlag(args, "all_day", flag: "all-day", into: &tokens)
    mcpOpt(args, "calendar_id", flag: "calendar", into: &tokens)
    mcpOpt(args, "location", flag: "location", into: &tokens)
    mcpOpt(args, "notes", flag: "notes", into: &tokens)
    mcpOpt(args, "url", flag: "url", into: &tokens)
    mcpOpt(args, "repeat", flag: "repeat", into: &tokens)
    mcpOpt(args, "alert_minutes", flag: "alert", into: &tokens)
  case "mac_calendar_edit_event":
    let changeKeys = ["title", "start", "end", "calendar_id", "location", "notes", "url"]
    guard changeKeys.contains(where: { args[$0] != nil }) else {
      throw Failure(code: "usage", message: "Provide at least one event change.")
    }
    tokens = ["calendar", "update", try mcpSubject(args, "event_ref", what: "event_ref")]
    mcpOpt(args, "title", flag: "title", into: &tokens)
    mcpOpt(args, "start", flag: "start", into: &tokens)
    mcpOpt(args, "end", flag: "end", into: &tokens)
    mcpOpt(args, "calendar_id", flag: "calendar", into: &tokens)
    mcpOpt(args, "location", flag: "location", into: &tokens)
    mcpOpt(args, "notes", flag: "notes", into: &tokens)
    mcpOpt(args, "url", flag: "url", into: &tokens)
    mcpOpt(args, "scope", flag: "span", into: &tokens)
  case "mac_calendar_delete_event":
    tokens = ["calendar", "delete", try mcpSubject(args, "event_ref", what: "event_ref")]
    mcpOpt(args, "scope", flag: "span", into: &tokens)
  case "mac_reminders_list_lists":
    tokens = ["reminders", "lists"]
    wrapKey = "lists"
  case "mac_reminders_search":
    tokens = ["reminders", "list"]
    mcpArray(args, "list_ids", flag: "list", into: &tokens)
    mcpFlag(args, "completed", flag: "completed", into: &tokens)
    mcpOpt(args, "due_before", flag: "due-before", into: &tokens)
    mcpOpt(args, "query", flag: "query", into: &tokens)
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_reminders_create":
    if args["repeat"] != nil && args["due"] == nil {
      throw Failure(code: "usage", message: "A repeating reminder needs due.")
    }
    tokens = ["reminders", "create"]
    mcpOpt(args, "title", flag: "title", into: &tokens)
    mcpOpt(args, "due", flag: "due", into: &tokens)
    mcpOpt(args, "list_id", flag: "list", into: &tokens)
    mcpOpt(args, "notes", flag: "notes", into: &tokens)
    mcpOpt(args, "priority", flag: "priority", into: &tokens)
    mcpOpt(args, "url", flag: "url", into: &tokens)
    mcpOpt(args, "repeat", flag: "repeat", into: &tokens)
  case "mac_reminders_edit":
    let changeKeys = ["title", "due", "list_id", "notes", "priority", "url"]
    guard changeKeys.contains(where: { args[$0] != nil }) else {
      throw Failure(code: "usage", message: "Provide at least one reminder change.")
    }
    tokens = ["reminders", "update", try mcpSubject(args, "reminder_ref", what: "reminder_ref")]
    mcpOpt(args, "title", flag: "title", into: &tokens)
    mcpOpt(args, "due", flag: "due", into: &tokens)
    mcpOpt(args, "list_id", flag: "list", into: &tokens)
    mcpOpt(args, "notes", flag: "notes", into: &tokens)
    mcpOpt(args, "priority", flag: "priority", into: &tokens)
    mcpOpt(args, "url", flag: "url", into: &tokens)
  case "mac_reminders_complete":
    tokens = ["reminders", "complete", try mcpSubject(args, "reminder_ref", what: "reminder_ref")]
    mcpFlag(args, "reopen", flag: "undo", into: &tokens)
  case "mac_reminders_delete":
    tokens = ["reminders", "delete", try mcpSubject(args, "reminder_ref", what: "reminder_ref")]
  case "mac_contacts_search":
    tokens = ["contacts", "search", try mcpSubject(args, "query", what: "query")]
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_contacts_read":
    tokens = ["contacts", "get", try mcpSubject(args, "contact_ref", what: "contact_ref")]
  case "mac_notes_list_folders":
    tokens = ["notes", "folders"]
    wrapKey = "folders"
  case "mac_notes_search":
    tokens = ["notes", "list"]
    mcpOpt(args, "folder_id", flag: "folder", into: &tokens)
    mcpOpt(args, "query", flag: "query", into: &tokens)
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_notes_read":
    tokens = ["notes", "get", try mcpSubject(args, "note_ref", what: "note_ref")]
  case "mac_notes_create":
    tokens = ["notes", "create"]
    mcpOpt(args, "title", flag: "title", into: &tokens)
    mcpOpt(args, "body", flag: "body", into: &tokens)
    mcpOpt(args, "folder_id", flag: "folder", into: &tokens)
    mcpOpt(args, "format", flag: "format", into: &tokens)
  case "mac_notes_append":
    tokens = ["notes", "append", try mcpSubject(args, "note_ref", what: "note_ref")]
    mcpOpt(args, "body", flag: "body", into: &tokens)
    mcpOpt(args, "format", flag: "format", into: &tokens)
  case "mac_notes_edit":
    tokens = ["notes", "update", try mcpSubject(args, "note_ref", what: "note_ref")]
    mcpOpt(args, "title", flag: "title", into: &tokens)
    mcpOpt(args, "body", flag: "body", into: &tokens)
    mcpOpt(args, "format", flag: "format", into: &tokens)
  case "mac_messages_list_chats":
    tokens = ["messages", "chats"]
    mcpOpt(args, "query", flag: "query", into: &tokens)
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_messages_read_chat":
    tokens = ["messages", "read", try mcpSubject(args, "chat_ref", what: "chat_ref")]
    mcpOpt(args, "before", flag: "before", into: &tokens)
    mcpOpt(args, "before_rowid", flag: "before-rowid", into: &tokens)
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_messages_search":
    tokens = ["messages", "search", try mcpSubject(args, "query", what: "query")]
    mcpOpt(args, "chat_ref", flag: "chat", into: &tokens)
    mcpOpt(args, "from", flag: "from", into: &tokens)
    mcpOpt(args, "to", flag: "to", into: &tokens)
    mcpOpt(args, "limit", flag: "limit", into: &tokens)
  case "mac_messages_send":
    tokens = ["messages", "send"]
    mcpOpt(args, "to", flag: "to", into: &tokens)
    mcpOpt(args, "chat_ref", flag: "chat", into: &tokens)
    mcpOpt(args, "body", flag: "body", into: &tokens)
    mcpOpt(args, "service", flag: "service", into: &tokens)
  default:
    throw Failure(code: "usage", message: "Unknown tool: \(name)")
  }
  let arguments = try Arguments(tokens)
  let app = arguments.positional[0]
  let verb = arguments.positional[1]
  guard let options = COMMANDS[app]?[verb] else {
    throw Failure(code: "usage", message: "Unsupported command \(app) \(verb).")
  }
  try arguments.allow(options)
  try checkValues(app, verb, arguments)
  return (try dispatchCommand(app, verb, arguments, modes: modes), wrapKey)
}

func emitJsonRpc(_ payload: [String: Any]) {
  emit(payload)
}

func runMcpServer(initialModes: [String: AppMode]) {
  var currentModes = initialModes
  while let line = readLine(strippingNewline: true) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
      let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else {
      emitJsonRpc([
        "jsonrpc": "2.0", "id": NSNull(),
        "error": ["code": -32700, "message": "Parse error"]
      ])
      continue
    }
    let id = request["id"]
    guard let method = request["method"] as? String else {
      if let id = id {
        emitJsonRpc([
          "jsonrpc": "2.0", "id": id,
          "error": ["code": -32600, "message": "Invalid Request"]
        ])
      }
      continue
    }
    let params = request["params"] as? [String: Any] ?? [:]

    if method == "arden/setAppModes" {
      let payload = (params["modes"] as? [String: Any]) ?? params
      do {
        currentModes = try applyModesUpdate(payload, onto: currentModes)
        emitJsonRpc([
          "jsonrpc": "2.0",
          "method": "notifications/tools/list_changed"
        ])
        if let id = id {
          emitJsonRpc([
            "jsonrpc": "2.0",
            "id": id,
            "result": ["modes": modesDictionary(currentModes)]
          ])
        }
      } catch {
        if let id = id {
          let failure = error as? Failure ?? Failure(code: "usage", message: error.localizedDescription)
          emitJsonRpc([
            "jsonrpc": "2.0",
            "id": id,
            "error": ["code": -32602, "message": failure.message]
          ])
        }
      }
      continue
    }

    // Notifications carry no id and expect no reply.
    if id == nil { continue }
    switch method {
    case "initialize":
      let version = (params["protocolVersion"] as? String) ?? "2025-03-26"
      emitJsonRpc([
        "jsonrpc": "2.0",
        "id": id!,
        "result": [
          "protocolVersion": version,
          "capabilities": ["tools": ["listChanged": true]],
          "serverInfo": ["name": "arden-apple", "version": VERSION]
        ]
      ])
    case "ping":
      emitJsonRpc(["jsonrpc": "2.0", "id": id!, "result": [String: Any]()])
    case "tools/list":
      emitJsonRpc([
        "jsonrpc": "2.0",
        "id": id!,
        "result": ["tools": mcpToolsList(modes: currentModes)]
      ])
    case "tools/call":
      guard let toolName = params["name"] as? String else {
        emitJsonRpc([
          "jsonrpc": "2.0", "id": id!,
          "error": ["code": -32602, "message": "Missing tool name"]
        ])
        continue
      }
      let toolArgs = params["arguments"] as? [String: Any] ?? [:]
      do {
        let (raw, wrapKey) = try runMcpToolCall(toolName, toolArgs, modes: currentModes)
        let structured: [String: Any]
        if let key = wrapKey {
          structured = [key: raw]
        } else if let obj = raw as? [String: Any] {
          structured = obj
        } else {
          structured = ["result": raw]
        }
        let encoded = try JSONSerialization.data(
          withJSONObject: structured, options: [.sortedKeys, .withoutEscapingSlashes])
        let text = String(data: encoded, encoding: .utf8) ?? "{}"
        emitJsonRpc([
          "jsonrpc": "2.0",
          "id": id!,
          "result": [
            "content": [["type": "text", "text": text]],
            "structuredContent": structured
          ]
        ])
      } catch {
        let failure =
          error as? Failure ?? Failure(code: "failed", message: error.localizedDescription)
        emitJsonRpc([
          "jsonrpc": "2.0",
          "id": id!,
          "result": [
            "isError": true,
            "content": [["type": "text", "text": mcpToolErrorWords(failure.message)]]
          ]
        ])
      }
    default:
      emitJsonRpc([
        "jsonrpc": "2.0", "id": id!,
        "error": ["code": -32601, "message": "Method not found: \(method)"]
      ])
    }
  }
}

func run() throws {
  let rawTokens = Array(CommandLine.arguments.dropFirst())
  if rawTokens.isEmpty || ["help", "--help", "-h"].contains(rawTokens[0]) {
    print(USAGE)
    return
  }
  if rawTokens[0] == "--version" {
    print("arden-apple \(VERSION)")
    return
  }
  let (explicitModes, tokens) = try extractModesArg(rawTokens)
  if tokens.first == "mcp" {
    guard tokens.count == 1 else {
      throw Failure(code: "usage", message: "mcp only accepts --modes SPEC.")
    }
    runMcpServer(initialModes: explicitModes ?? DEFAULT_APP_MODES)
    return
  }
  let arguments = try Arguments(tokens)
  let app = arguments.positional.first ?? ""
  if app == "status" {
    emit(buildStatusPayload())
    return
  }
  let verb = arguments.positional.count > 1 ? arguments.positional[1] : ""
  guard let verbs = COMMANDS[app] else {
    throw Failure(
      code: "usage",
      message: "The first word is status, mcp, calendar, reminders, contacts, notes or messages. See `arden-apple help`."
    )
  }
  guard let options = verbs[verb] else {
    throw Failure(
      code: "usage",
      message: "\(app) takes \(verbs.keys.sorted().joined(separator: ", ")). See `arden-apple help`."
    )
  }
  try arguments.allow(options)
  try checkValues(app, verb, arguments)
  let takesSubject = ["get", "update", "delete", "complete", "search", "append", "read"].contains(verb)
  guard arguments.positional.count <= (takesSubject ? 3 : 2) else {
    throw Failure(
      code: "usage",
      message: "Unexpected word \"\(arguments.positional.last!)\". Put a value with spaces in quotes.")
  }
  emit(try dispatchCommand(app, verb, arguments, modes: explicitModes))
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
