import 'package:flutter/material.dart';

import 'runtime/enterprise_http_overrides.dart';
import 'shell/handoff_deep_link.dart';
import 'shell/shell_app.dart';

Future<void> main(List<String> args) async {
  WidgetsFlutterBinding.ensureInitialized();
  await EnterpriseHttpOverrides.install();
  final initialHandoff = HandoffDeepLink.tryParseFromArgs(args);
  runApp(
    XWorkmateShellApp(
      initialHandoffSessionId: initialHandoff?.sessionId,
    ),
  );
}
