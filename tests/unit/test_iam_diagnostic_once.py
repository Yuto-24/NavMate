"""Temporary #281 diagnostic: network-free tests of reserved-slot routing and one POST."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch

from scripts.static_ops import iam_diagnostic_once as probe


class Diagnostic(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.env = {
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_ACTOR": "owner",
            "IAM_ONCE_OWNER": "OWNER",
            "IAM_ONCE_ENABLED": "true",
            "IAM_ONCE_SELECTED": "true",
            "GITHUB_RUN_ATTEMPT": "1",
            "GITHUB_RUN_NUMBER": "73",
            "IAM_ONCE_SLOT": "73:1000:1600",
            "IAM_ONCE_PROJECT": "synthetic-project",
            "IAM_ONCE_TOKEN": "fake",
            "RUNNER_TEMP": tmp.name,
        }
        def mock_post(project, token, timeout, before_send):
            if before_send() <= 0:
                return 0, b""
            return 200, b'{"permissions":["monitoring.timeSeries.list"]}'

        self.post = Mock(side_effect=mock_post)

    def check(self, env=None, at=1200):
        return probe.query(self.env if env is None else env, lambda: at, self.post)

    def test_one_attempt_and_no_retry(self):
        self.assertEqual(self.check(), (True, "yes"))
        self.assertEqual(self.check(), (False, "unknown"))
        self.post.assert_called_once()
        self.assertEqual(self.post.call_args.args[:3], ("synthetic-project", "fake", 10))

    def test_timeout_after_send_is_not_retried(self):
        def fail_after_send(project, token, timeout, before_send):
            before_send()
            raise TimeoutError("secret raw response")

        self.post.side_effect = fail_after_send
        self.assertEqual(self.check(), (True, "unknown"))
        self.assertEqual(self.check(), (False, "unknown"))
        self.post.assert_called_once()

    def test_fail_closed_without_network(self):
        for key, value in [
            ("GITHUB_EVENT_NAME", "schedule"), ("GITHUB_REF", "refs/heads/dev"),
            ("GITHUB_ACTOR", "other"), ("IAM_ONCE_ENABLED", "false"),
            ("IAM_ONCE_SELECTED", "false"), ("GITHUB_RUN_ATTEMPT", "2"),
            ("GITHUB_RUN_NUMBER", "74"), ("IAM_ONCE_SLOT", ""),
            ("IAM_ONCE_SLOT", "73:1000:1601"), ("IAM_ONCE_PROJECT", "../x"),
            ("IAM_ONCE_TOKEN", ""),
        ]:
            self.assertEqual(self.check({**self.env, key: value}), (False, "unknown"))
        self.assertEqual(self.check(at=999), (False, "unknown"))
        self.assertEqual(self.check(at=1600), (False, "unknown"))
        self.post.assert_not_called()

    def test_expiry_after_claim(self):
        self.assertEqual(probe.query(self.env, iter([1599, 1600]).__next__, self.post),
                         (False, "unknown"))
        self.post.assert_not_called()

    def test_fixed_results_only(self):
        for status, body, expected in [
            (200, b'{}', "no"), (200, b'{"permissions":[]}', "no"),
            (200, b'{"permissions":["monitoring.timeSeries.list"]}', "yes"),
            (200, b'{"permissions":["other"]}', "unknown"),
            (200, b'{"permissions":[],"permissions":[]}', "unknown"),
            (200, b'[]', "unknown"), (200, b'x' * 4097, "unknown"),
            (403, b'{"error":{"message":"private"}}', "unknown"),
            (429, b'{}', "unknown"), (500, b'{}', "unknown"),
        ]:
            self.assertEqual(probe.classify(status, body), expected)

    def test_expiry_during_connect_does_not_send(self):
        connection = MagicMock()
        with patch.object(probe.http.client, "HTTPSConnection", return_value=connection):
            times = iter([1599, 1599, 1600])
            self.assertEqual(probe.query(self.env, times.__next__), (False, "unknown"))
        connection.connect.assert_called_once()
        connection.request.assert_not_called()
        connection.close.assert_called_once()

    def test_exact_request_host_scope_and_no_redirect(self):
        connection = MagicMock()
        response = connection.getresponse.return_value.__enter__.return_value
        response.status = 200
        response.read.return_value = b'{}'
        with patch.object(probe.http.client, "HTTPSConnection", return_value=connection) as create:
            self.assertEqual(
                probe.post_once("synthetic-project", "fake", 3, lambda: 2), (200, b'{}')
            )
        create.assert_called_once_with("cloudresourcemanager.googleapis.com", timeout=3)
        connection.connect.assert_called_once()
        connection.sock.settimeout.assert_called_once_with(2)
        connection.request.assert_called_once()
        args = connection.request.call_args.args
        kwargs = connection.request.call_args.kwargs
        self.assertEqual(args, ("POST", "/v1/projects/synthetic-project:testIamPermissions"))
        self.assertEqual(json.loads(kwargs["body"]), {"permissions": [probe.PERMISSION]})
        self.assertEqual(
            kwargs["headers"], {"Authorization": "Bearer fake", "Content-Type": "application/json"}
        )
        connection.close.assert_called_once()

    def test_workflow_scope_is_isolated_and_defaults_off(self):
        root = Path(__file__).parents[2]
        workflow = (root / ".github/workflows/static-monitor.yml").read_text()
        before, after = workflow.split("  iam-test-once:", 1)
        self.assertNotIn("iam.test", before)
        self.assertIn(
            "github.event_name == 'workflow_dispatch' && inputs.iam_test_once && "
            "'static-monitor-iam-once' || 'static-monitor'",
            before,
        )
        self.assertIn("default: false", before)
        self.assertIn("github.run_attempt == '1'", after)
        self.assertIn("github.actor == github.repository_owner", after)
        self.assertIn("steps.slot.outputs.allowed == 'true'", after)
        self.assertIn("access_token_lifetime: 60s", after)
        self.assertIn("access_token_scopes: https://www.googleapis.com/auth/iam.test", after)
        self.assertNotIn("upload-artifact", after)
        self.assertNotIn("secrets.", after)
        self.assertNotIn("actions: write", after)


if __name__ == "__main__":
    unittest.main()
