import AppKit
import Foundation
import UserNotifications
import NodeAPI

private struct SettingsResult {
    let authorization: Int
    let bundleId: String
    let bundlePath: String
}

// Node-API supplies the process bridge; UserNotifications runs in Electron's
// posting process, so Bundle.main is the notification owner's bundle.
@_cdecl("napi_register_module_v1")
public func initialize(_ env: napi_env?, _ exports: napi_value?) -> napi_value? {
    var queryFn: napi_value?
    var hapticFn: napi_value?
    guard napi_create_function(env, "query", -1, query, nil, &queryFn) == napi_ok,
          napi_set_named_property(env, exports, "query", queryFn) == napi_ok,
          napi_create_function(env, "hapticTick", -1, hapticTick, nil, &hapticFn) == napi_ok,
          napi_set_named_property(env, exports, "hapticTick", hapticFn) == napi_ok else { return nil }
    return exports
}

private func hapticTick(_ env: napi_env?, _ info: napi_callback_info?) -> napi_value? {
    var argc: Int = 1
    var arg: napi_value?
    var code: Int32 = 0
    if napi_get_cb_info(env, info, &argc, &arg, nil, nil) == napi_ok, argc >= 1, let arg {
        _ = napi_get_value_int32(env, arg, &code)
    }
    let pattern: NSHapticFeedbackManager.FeedbackPattern
    switch code {
    case 1:
        pattern = .levelChange
    case 2:
        pattern = .generic
    default:
        pattern = .alignment
    }
    NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
    return nil
}

private func query(_ env: napi_env?, _ info: napi_callback_info?) -> napi_value? {
    guard let bundleId = Bundle.main.bundleIdentifier,
          Bundle.main.bundleURL.pathExtension == "app" else {
        napi_throw_error(env, nil, "Notification settings require an application bundle")
        return nil
    }
    let bundlePath = Bundle.main.bundleURL.resolvingSymlinksInPath().path
    var promise: napi_value?
    var deferred: napi_deferred?
    var name: napi_value?
    var callback: napi_threadsafe_function?
    guard napi_create_promise(env, &deferred, &promise) == napi_ok,
          napi_create_string_utf8(env, "notification-settings", -1, &name) == napi_ok,
          napi_create_threadsafe_function(
            env, nil, nil, name, 0, 1, nil, nil,
            deferred.map(UnsafeMutableRawPointer.init), complete, &callback
          ) == napi_ok else {
        napi_throw_error(env, nil, "Cannot create notification settings callback")
        return nil
    }
    // This read must not hold Electron open during shutdown. All JavaScript
    // work stays in complete(), which Node-API schedules on its own thread.
    napi_unref_threadsafe_function(env, callback)
    UNUserNotificationCenter.current().getNotificationSettings { settings in
        let result = UnsafeMutablePointer<SettingsResult>.allocate(capacity: 1)
        result.initialize(to: SettingsResult(
            authorization: settings.authorizationStatus.rawValue,
            bundleId: bundleId,
            bundlePath: bundlePath
        ))
        let status = napi_call_threadsafe_function(callback, result, napi_tsfn_nonblocking)
        if status != napi_ok {
            result.deinitialize(count: 1)
            result.deallocate()
        }
        // napi_closing already relinquishes this thread's ownership.
        if status != napi_closing {
            napi_release_threadsafe_function(callback, napi_tsfn_release)
        }
    }
    return promise
}

private func complete(
    _ env: napi_env?, _ function: napi_value?,
    _ context: UnsafeMutableRawPointer?, _ data: UnsafeMutableRawPointer?
) {
    guard let data else { return }
    let result = data.assumingMemoryBound(to: SettingsResult.self)
    defer {
        result.deinitialize(count: 1)
        result.deallocate()
    }
    // Node can drain the queue after the environment was destroyed.
    guard let env, let context else { return }
    var value: napi_value?
    var authorization: napi_value?
    var bundleId: napi_value?
    var bundlePath: napi_value?
    guard napi_create_object(env, &value) == napi_ok,
          napi_create_int32(env, Int32(result.pointee.authorization), &authorization) == napi_ok,
          napi_create_string_utf8(env, result.pointee.bundleId, -1, &bundleId) == napi_ok,
          napi_create_string_utf8(env, result.pointee.bundlePath, -1, &bundlePath) == napi_ok,
          napi_set_named_property(env, value, "authorization", authorization) == napi_ok,
          napi_set_named_property(env, value, "bundleId", bundleId) == napi_ok,
          napi_set_named_property(env, value, "bundlePath", bundlePath) == napi_ok else {
        var error: napi_value?
        napi_get_and_clear_last_exception(env, &error)
        napi_reject_deferred(env, OpaquePointer(context), error)
        return
    }
    napi_resolve_deferred(env, OpaquePointer(context), value)
}
