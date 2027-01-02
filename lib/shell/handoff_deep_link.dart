import 'package:flutter/foundation.dart';

/// Strictly zero-token deep link for opening a synced cloud session in the local
/// XWorkmate Desktop App (`xworkmate://handoff?handoffSession=<id>`).
///
/// Security invariants:
/// - Only the `xworkmate` scheme and `handoff` host are accepted.
/// - Only a single `handoffSession` query parameter is permitted; any extra
///   query parameters (such as `token`, `secret`, `auth`, `cookie`), embedded
///   userinfo credentials, or fragments are rejected.
/// - `sessionId` must strictly match `[A-Za-z0-9._:@-]{1,128}` and cannot be
///   `.` or `..`.
@immutable
class HandoffDeepLink {
  const HandoffDeepLink({required this.sessionId});

  static const String scheme = 'xworkmate';
  static const String handoffHost = 'handoff';
  static const String sessionQueryParam = 'handoffSession';

  static final RegExp validSessionIdPattern = RegExp(
    r'^[A-Za-z0-9._:@-]{1,128}$',
  );
  static final RegExp _controlOrWhitespacePattern = RegExp(
    r'[\s\x00-\x1F\x7F]',
  );

  final String sessionId;

  /// Returns true if [rawSessionId] satisfies the strict session ID allowlist.
  static bool isValidSessionId(String? rawSessionId) {
    if (rawSessionId == null) {
      return false;
    }
    final trimmed = rawSessionId.trim();
    if (trimmed.isEmpty || trimmed == '.' || trimmed == '..') {
      return false;
    }
    return validSessionIdPattern.hasMatch(trimmed);
  }

  /// Parses and validates a raw `xworkmate://handoff?handoffSession=<id>` URI.
  /// Returns `null` if the URI is malformed or violates zero-token constraints.
  static HandoffDeepLink? tryParse(String? rawUri) {
    if (rawUri == null) {
      return null;
    }
    final trimmed = rawUri.trim();
    if (trimmed.isEmpty || _controlOrWhitespacePattern.hasMatch(trimmed)) {
      return null;
    }

    final uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasScheme) {
      return null;
    }
    if (uri.scheme.toLowerCase() != scheme) {
      return null;
    }
    if (uri.host.toLowerCase() != handoffHost) {
      return null;
    }
    if (uri.userInfo.isNotEmpty || uri.hasPort || uri.hasFragment) {
      return null;
    }
    if (uri.path.isNotEmpty && uri.path != '/') {
      return null;
    }

    final allParams = uri.queryParametersAll;
    if (allParams.length != 1 || !allParams.containsKey(sessionQueryParam)) {
      return null;
    }
    final values = allParams[sessionQueryParam];
    if (values == null || values.length != 1) {
      return null;
    }
    final sessionId = values.first.trim();
    if (!isValidSessionId(sessionId)) {
      return null;
    }
    return HandoffDeepLink(sessionId: sessionId);
  }

  /// Extracts the first valid [HandoffDeepLink] from process CLI arguments
  /// (used for cold-start protocol invocations on Linux and Windows).
  static HandoffDeepLink? tryParseFromArgs(List<String> args) {
    for (final arg in args) {
      final parsed = tryParse(arg);
      if (parsed != null) {
        return parsed;
      }
    }
    return null;
  }

  /// Builds the loopback DSH WebView URL (`http://127.0.0.1:<port>/?handoffSession=<id>`).
  ///
  /// Refuses non-loopback or non-HTTP endpoints so desktop handoff deep links
  /// never append parameters onto unintended external origins.
  Uri applyToLoopbackEndpoint(Uri endpointUri) {
    if (!isLoopbackEndpoint(endpointUri)) {
      throw ArgumentError.value(
        endpointUri,
        'endpointUri',
        'Handoff deep links may only target the local loopback HTTP DSH endpoint.',
      );
    }
    return Uri(
      scheme: endpointUri.scheme,
      host: endpointUri.host,
      port: endpointUri.hasPort ? endpointUri.port : null,
      path: '/',
      queryParameters: <String, String>{sessionQueryParam: sessionId},
    );
  }

  /// Returns true when [endpointUri] is a local loopback `http://` origin.
  static bool isLoopbackEndpoint(Uri endpointUri) {
    if (endpointUri.scheme.toLowerCase() != 'http') {
      return false;
    }
    final host = endpointUri.host.toLowerCase();
    return host == '127.0.0.1' || host == 'localhost';
  }

  @override
  bool operator ==(Object other) =>
      other is HandoffDeepLink && other.sessionId == sessionId;

  @override
  int get hashCode => sessionId.hashCode;

  @override
  String toString() => 'HandoffDeepLink(sessionId: $sessionId)';
}
