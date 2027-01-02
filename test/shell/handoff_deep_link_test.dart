import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:xworkmate/shell/dsh_runtime_supervisor.dart';
import 'package:xworkmate/shell/handoff_deep_link.dart';
import 'package:xworkmate/shell/native_bridge.dart';
import 'package:xworkmate/shell/shell_app.dart';

import 'dsh_runtime_supervisor_test.dart';

void main() {
  group('HandoffDeepLink', () {
    test('parses valid zero-token xworkmate://handoff?handoffSession=<id> URIs', () {
      final parsed = HandoffDeepLink.tryParse(
        'xworkmate://handoff?handoffSession=sess_01:abc-9.foo@bar',
      );
      expect(parsed, isNotNull);
      expect(parsed!.sessionId, 'sess_01:abc-9.foo@bar');

      final withTrailingSlash = HandoffDeepLink.tryParse(
        'XWORKMATE://HANDOFF/?handoffSession=import-08bb6622-1234',
      );
      expect(withTrailingSlash, isNotNull);
      expect(withTrailingSlash!.sessionId, 'import-08bb6622-1234');

      final maxLenId = 'a' * 128;
      expect(
        HandoffDeepLink.tryParse(
          'xworkmate://handoff?handoffSession=$maxLenId',
        )?.sessionId,
        maxLenId,
      );
    });

    test('rejects tokens, extra query params, credentials, bad schemes/hosts, and invalid session IDs', () {
      final rejectedCases = <String>[
        '',
        '   ',
        'https://xworkmate-cloud.svc.plus/?handoffSession=sess-1',
        'http://127.0.0.1:8080/?handoffSession=sess-1',
        'xworkmate://pair?handoffSession=sess-1',
        'xworkmate://other/path?handoffSession=sess-1',
        'xworkmate://handoff/extra?handoffSession=sess-1',
        'xworkmate://user:pass@handoff?handoffSession=sess-1',
        'xworkmate://handoff:8080?handoffSession=sess-1',
        'xworkmate://handoff?handoffSession=sess-1#frag',
        // Zero-token strictness: any extra query param must be rejected.
        'xworkmate://handoff?handoffSession=sess-1&token=secret',
        'xworkmate://handoff?handoffSession=sess-1&BRIDGE_AUTH_TOKEN=secret',
        'xworkmate://handoff?handoffSession=sess-1&access_token=abc',
        'xworkmate://handoff?handoffSession=sess-1&handoffSession=sess-2',
        'xworkmate://handoff',
        'xworkmate://handoff?handoffSession=',
        'xworkmate://handoff?handoffSession=.',
        'xworkmate://handoff?handoffSession=..',
        'xworkmate://handoff?handoffSession=../etc/passwd',
        'xworkmate://handoff?handoffSession=sess%20space',
        'xworkmate://handoff?handoffSession=${'a' * 129}',
        'xworkmate://handoff?handoffSession=bad/slash',
        'xworkmate://handoff?handoffSession=sess-1\nnewline',
      ];

      for (final raw in rejectedCases) {
        expect(
          HandoffDeepLink.tryParse(raw),
          isNull,
          reason: 'Expected deep link to be rejected: $raw',
        );
      }
    });

    test('tryParseFromArgs extracts first valid handoff link while ignoring flags', () {
      final parsed = HandoffDeepLink.tryParseFromArgs(<String>[
        '--safe-mode',
        'xworkmate://handoff?handoffSession=bad&token=nope',
        'xworkmate://handoff?handoffSession=sess-cli-42',
      ]);
      expect(parsed, const HandoffDeepLink(sessionId: 'sess-cli-42'));

      expect(
        HandoffDeepLink.tryParseFromArgs(<String>['--safe-mode', '--verbose']),
        isNull,
      );
    });

    test('applyToLoopbackEndpoint appends handoffSession only to loopback HTTP origins', () {
      const link = HandoffDeepLink(sessionId: 'sess-loopback-99');
      final target = link.applyToLoopbackEndpoint(
        Uri.parse('http://127.0.0.1:50123'),
      );
      expect(
        target.toString(),
        'http://127.0.0.1:50123/?handoffSession=sess-loopback-99',
      );

      final localhostTarget = link.applyToLoopbackEndpoint(
        Uri.parse('http://localhost:50123/chat'),
      );
      expect(
        localhostTarget.toString(),
        'http://localhost:50123/?handoffSession=sess-loopback-99',
      );

      expect(
        () => link.applyToLoopbackEndpoint(
          Uri.parse('https://xworkmate-cloud.svc.plus'),
        ),
        throwsArgumentError,
      );
      expect(
        () => link.applyToLoopbackEndpoint(
          Uri.parse('http://evil.example.com:8080'),
        ),
        throwsArgumentError,
      );
    });
  });

  group('XWorkmateShellApp handoff deep-link integration', () {
    late Directory tempRoot;
    late Directory runtimeDir;
    late Directory homeDir;

    setUp(() {
      tempRoot = Directory.systemTemp.createTempSync('xworkmate_deeplink_');
      runtimeDir = Directory('${tempRoot.path}/dsh-runtime')
        ..createSync(recursive: true);
      File('${runtimeDir.path}/distro.manifest.json')
          .writeAsStringSync('{"name":"xworkmate-dsh-distro"}');
      Directory('${runtimeDir.path}/dist').createSync(recursive: true);
      File('${runtimeDir.path}/dist/host.mjs').writeAsStringSync('// host\n');
      Directory('${runtimeDir.path}/node/bin').createSync(recursive: true);
      File('${runtimeDir.path}/node/bin/node').writeAsStringSync('');
      homeDir = Directory('${tempRoot.path}/dsh-home');
    });

    tearDown(() {
      if (tempRoot.existsSync()) {
        tempRoot.deleteSync(recursive: true);
      }
    });

    testWidgets('loads initialHandoffSessionId and updates loopback URL on hot-start openDeepLink while rejecting tokenized links', (
      tester,
    ) async {
      final runner = FakeDshProcessRunner((_, _) => FakeDshProcessHandle());
      final httpClient = MockClient((_) async => http.Response('ok', 200));

      final supervisor = DshRuntimeSupervisor(
        config: DshRuntimeConfig(
          isMobilePlatform: false,
          isDebugMode: false,
          bundledRuntimeDir: runtimeDir.path,
          userHomeDir: homeDir.path,
        ),
        processRunner: runner,
        httpClient: httpClient,
        portPicker: () async => 50211,
        tokenGenerator: () => 'deeplink-test-token',
        delayFn: (_) async {},
      );
      addTearDown(supervisor.dispose);

      Uri? latestEndpoint;
      await tester.pumpWidget(
        XWorkmateShellApp(
          supervisor: supervisor,
          nativeBridge: NativeBridgeDispatcher(operatingSystem: 'macos'),
          initialHandoffSessionId: 'sess-cold-start-1',
          webViewBuilder: (context, endpointUri, launchToken, bridge) {
            latestEndpoint = endpointUri;
            return Container(
              key: const Key('shell_webview'),
              child: Text(endpointUri.toString()),
            );
          },
        ),
      );
      await tester.pumpAndSettle();

      expect(
        latestEndpoint.toString(),
        'http://127.0.0.1:50211/?handoffSession=sess-cold-start-1',
      );

      if (Platform.isMacOS) {
        const codec = StandardMethodCodec();
        final messenger = tester.binding.defaultBinaryMessenger;

        // Valid hot-start deep link updates WebView URI and returns true.
        ByteData? validReply;
        await messenger.handlePlatformMessage(
          'plus.svc.xworkmate/app_lifecycle',
          codec.encodeMethodCall(
            const MethodCall(
              'openDeepLink',
              'xworkmate://handoff?handoffSession=sess-hot-start-2',
            ),
          ),
          (data) {
            validReply = data;
          },
        );
        expect(codec.decodeEnvelope(validReply!), isTrue);
        await tester.pumpAndSettle();
        expect(
          latestEndpoint.toString(),
          'http://127.0.0.1:50211/?handoffSession=sess-hot-start-2',
        );

        // Tokenized deep link is rejected (returns false) and leaves active WebView URI unchanged.
        ByteData? rejectedReply;
        await messenger.handlePlatformMessage(
          'plus.svc.xworkmate/app_lifecycle',
          codec.encodeMethodCall(
            const MethodCall(
              'openDeepLink',
              'xworkmate://handoff?handoffSession=sess-evil&token=leaked',
            ),
          ),
          (data) {
            rejectedReply = data;
          },
        );
        expect(codec.decodeEnvelope(rejectedReply!), isFalse);
        await tester.pumpAndSettle();
        expect(
          latestEndpoint.toString(),
          'http://127.0.0.1:50211/?handoffSession=sess-hot-start-2',
        );
      }
    });
  });
}
