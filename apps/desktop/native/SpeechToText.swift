import AVFoundation
import Foundation
import Speech

// macOS 26 and later use SpeechAnalyzer (SpeechTranscriber or DictationTranscriber); it needs no Speech
// Recognition permission. Earlier macOS uses SFSpeechRecognizer, on-device only, which
// does (macOS asks once, for Arden).

func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}

struct SpeechFailure: Error {
    let kind: String
    let message: String
}

func fail(_ failure: SpeechFailure) -> Never {
    emit(["error": failure.kind, "message": failure.message])
    exit(1)
}

func wantedLocale(_ override: String?) -> Locale {
    if let override { return Locale(identifier: override) }
    if let dictation = CFPreferencesCopyAppValue(
        "DictationIMLocaleIdentifier" as CFString,
        "com.apple.speech.recognition.AppleSpeechRecognition.prefs" as CFString
    ) as? String, !dictation.isEmpty {
        return Locale(identifier: dictation)
    }
    if let first = Locale.preferredLanguages.first { return Locale(identifier: first) }
    return Locale(identifier: "en-US")
}

func localeTag(_ locale: Locale) -> String {
    locale.identifier(.bcp47)
}


@available(macOS 26, *)
enum Engine {
    case speech(SpeechTranscriber)
    case dictation(DictationTranscriber)

    var module: any SpeechModule {
        switch self {
        case .speech(let module): module
        case .dictation(let module): module
        }
    }
}

@available(macOS 26, *)
func engine(for wanted: Locale) async throws -> (Engine, Locale) {
    for candidate in [wanted, Locale(identifier: "en-US")] {
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: candidate) else { continue }
        if SpeechTranscriber.isAvailable,
           let same = await SpeechTranscriber.supportedLocale(equivalentTo: locale),
           localeTag(same) == localeTag(locale) {
            return (.speech(SpeechTranscriber(locale: locale, preset: .transcription)), locale)
        }
        let dictation = DictationTranscriber(
            locale: locale,
            contentHints: [],
            transcriptionOptions: [.punctuation],
            reportingOptions: [],
            attributeOptions: []
        )
        return (.dictation(dictation), locale)
    }
    throw SpeechFailure(kind: "unavailable", message: "No speech model for \(localeTag(wanted)).")
}

@available(macOS 26, *)
func installModel(for engine: Engine) async throws {
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [engine.module]) {
        try await request.downloadAndInstall()
    }
}

@available(macOS 26, *)
func prepareAnalyzer(_ wanted: Locale) async throws -> Locale {
    let (engine, locale) = try await engine(for: wanted)
    try await installModel(for: engine)
    return locale
}

@available(macOS 26, *)
func finalText(of engine: Engine) async throws -> String {
    var text = ""
    switch engine {
    case .speech(let module):
        for try await result in module.results where result.isFinal { text += String(result.text.characters) }
    case .dictation(let module):
        for try await result in module.results where result.isFinal { text += String(result.text.characters) }
    }
    return text
}

@available(macOS 26, *)
func transcribeAnalyzer(_ url: URL, _ wanted: Locale) async throws -> (String, Locale) {
    let (engine, locale) = try await engine(for: wanted)
    try await installModel(for: engine)
    let file = try AVAudioFile(forReading: url)
    let collect = Task { try await finalText(of: engine) }
    let analyzer = SpeechAnalyzer(modules: [engine.module])
    if let end = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: end)
    } else {
        await analyzer.cancelAndFinishNow()
    }
    let text = try await collect.value
    return (text.trimmingCharacters(in: .whitespacesAndNewlines), locale)
}


func authorize() async throws {
    var status = SFSpeechRecognizer.authorizationStatus()
    if status == .notDetermined {
        status = await withCheckedContinuation { done in
            SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }
        }
    }
    switch status {
    case .authorized: return
    case .denied, .restricted:
        throw SpeechFailure(kind: "denied", message: "macOS does not let Arden use speech recognition.")
    default:
        throw SpeechFailure(kind: "denied", message: "Speech recognition was not allowed.")
    }
}

func onDeviceRecognizer(_ wanted: Locale) throws -> SFSpeechRecognizer {
    let candidates = [wanted, Locale(identifier: "en-US")]
    for locale in candidates {
        if let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition {
            return recognizer
        }
    }
    throw SpeechFailure(kind: "unavailable", message: "No on-device speech model for \(localeTag(wanted)).")
}

func transcribeRecognizer(_ url: URL, _ wanted: Locale) async throws -> (String, Locale) {
    try await authorize()
    let recognizer = try onDeviceRecognizer(wanted)
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false
    request.addsPunctuation = true
    let text: String = try await withCheckedThrowingContinuation { done in
        var finished = false
        recognizer.recognitionTask(with: request) { result, error in
            if finished { return }
            if let error {
                finished = true
                done.resume(throwing: SpeechFailure(kind: "failed", message: error.localizedDescription))
            } else if let result, result.isFinal {
                finished = true
                done.resume(returning: result.bestTranscription.formattedString)
            }
        }
    }
    return (text, recognizer.locale)
}


func option(_ name: String, in arguments: [String]) -> String? {
    guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
    return arguments[index + 1]
}

func run() async throws -> [String: Any] {
    let arguments = CommandLine.arguments
    let wanted = wantedLocale(option("--locale", in: arguments))
    if arguments.contains("--prepare") {
        if #available(macOS 26, *) {
            return ["locale": localeTag(try await prepareAnalyzer(wanted))]
        }
        try await authorize()
        return ["locale": localeTag(try onDeviceRecognizer(wanted).locale)]
    }
    guard let path = option("--transcribe", in: arguments) else {
        throw SpeechFailure(kind: "failed", message: "usage: speech-to-text --prepare | --transcribe <wav> [--locale id]")
    }
    let url = URL(fileURLWithPath: path)
    let (text, locale): (String, Locale)
    if #available(macOS 26, *) {
        (text, locale) = try await transcribeAnalyzer(url, wanted)
    } else {
        (text, locale) = try await transcribeRecognizer(url, wanted)
    }
    return ["text": text, "locale": localeTag(locale)]
}

Task {
    do {
        emit(try await run())
        exit(0)
    } catch let failure as SpeechFailure {
        fail(failure)
    } catch {
        fail(SpeechFailure(kind: "failed", message: error.localizedDescription))
    }
}
dispatchMain()
