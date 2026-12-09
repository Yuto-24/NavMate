"""Review gates and secret boundary for the manual airport Worker deployment."""
import json
import stat
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import deploy_airports as deployment


class TestAirportDeployment(unittest.TestCase):
    settings = {
        "NOTAM_REFRESH_AIRPORTS": "RJFM,RJFS",
        "NOTAM_REFRESH_MINUTES": "15",
        "NOTAM_S2019_DAILY_LIMIT": "384",
        "NOTAM_AIRPORT_DEPLOY_ENABLED": "true",
        "NOTAM_AIRPORT_PUBLIC_ENABLED": "true",
        "CLOUDFLARE_ACCOUNT_ID": "f" * 32,
        "CLOUDFLARE_API_TOKEN": "fictional-token",
        "NOTAM_S2019_ACCOUNT_ID": "fictional-account",
        "NOTAM_S2019_PASSWORD": "fictional-password",
    }

    def profile(self, mode, **overrides):
        return deployment.operational_config({**self.settings, "NOTAM_OPERATION": mode, **overrides},
                                             {"RJFM", "RJFS"})

    def test_private_and_public_route_are_separate(self):
        parser, private = self.profile("private")
        _, public = self.profile("publish")
        self.assertEqual(private["services"][0]["service"], parser["name"])
        self.assertEqual(parser["routes"], [])
        self.assertEqual(private["routes"], [])
        self.assertEqual(public["routes"], [{"pattern": "navmate.yuto24.com/api/notam/airports/*",
                                             "zone_name": "yuto24.com"}])
        for config in (parser, private, public):
            self.assertFalse(config["workers_dev"])
            self.assertFalse(config["preview_urls"])
        self.assertEqual(private["triggers"], {"crons": ["*/15 * * * *"]})

    def test_invalid_config_and_missing_flags_are_rejected(self):
        for mode, kwargs in (
            ("private", {"NOTAM_AIRPORT_DEPLOY_ENABLED": ""}),
            ("publish", {"NOTAM_AIRPORT_PUBLIC_ENABLED": ""}),
            ("publish", {"NOTAM_S2019_DAILY_LIMIT": "383"}),
            ("private", {"NOTAM_S2019_DAILY_LIMIT": "3"}),
            ("private", {"NOTAM_S2019_DAILY_LIMIT": "04"}),
            ("private", {"NOTAM_REFRESH_MINUTES": "30"}),
            ("private", {"NOTAM_REFRESH_AIRPORTS": "RJFM,RJFM"}),
            ("private", {"NOTAM_REFRESH_AIRPORTS": "RJFM,ZZZZ"}),
            ("invalid", {}),
        ):
            with self.subTest(mode=mode, args=kwargs), self.assertRaises(deployment.ConfigError):
                self.profile(mode, **kwargs)

    def test_worker_catalog_supports_hokkaido_without_changing_the_planning_catalog(self):
        accepted = deployment.accepted_airports()
        hokkaido = {"RJCB", "RJCC", "RJCH", "RJCJ", "RJCK", "RJCM", "RJCN", "RJCO",
                    "RJCW", "RJEB", "RJEC", "RJEO", "RJER"}
        self.assertTrue(hokkaido <= accepted)
        self.assertTrue({"RJFM", "RJFU"} <= accepted)
        self.assertNotIn("RJCR", accepted)
        profile = {**self.settings, "NOTAM_OPERATION": "validate",
                   "NOTAM_REFRESH_AIRPORTS": "RJFM,RJCC,RJCB"}
        _, worker = deployment.operational_config(profile, accepted)
        self.assertEqual(worker["vars"]["NOTAM_REFRESH_AIRPORTS"], "RJFM,RJCC,RJCB")

    def test_airport_count_is_limited_by_catalog_and_the_daily_budget_not_eight(self):
        airports = [f"QZZ{chr(65 + index)}" for index in range(20)]
        env = {**self.settings, "NOTAM_OPERATION": "publish",
               "NOTAM_REFRESH_AIRPORTS": ",".join(airports), "NOTAM_S2019_DAILY_LIMIT": "3840"}
        _, worker = deployment.operational_config(env, set(airports))
        self.assertEqual(worker["vars"]["NOTAM_REFRESH_AIRPORTS"], ",".join(airports))
        self.assertEqual(worker["triggers"], {"crons": ["*/15 * * * *"]})
        for invalid in (
            {"NOTAM_S2019_DAILY_LIMIT": "3839"},
            {"NOTAM_REFRESH_AIRPORTS": ",".join(airports + [airports[0]])},
            {"NOTAM_REFRESH_AIRPORTS": ",".join(airports + ["XXXX"])},
            {"NOTAM_REFRESH_AIRPORTS": ""},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(deployment.ConfigError):
                deployment.operational_config({**env, **invalid}, set(airports))

    def test_disabling_requires_neither_swim_values_nor_flags(self):
        parser, worker = deployment.operational_config({"NOTAM_OPERATION": "disable"}, set())
        self.assertEqual(parser["routes"], [])
        self.assertEqual(worker["routes"], [])
        self.assertEqual(worker["triggers"], {"crons": []})
        self.assertEqual(worker["vars"]["NOTAM_AIRPORT_FEED_ENABLED"], "0")

    def test_configure_worker_after_parser_with_isolated_secrets(self):
        calls = []
        staging = None

        def wrangler(command, *, cwd, env, check):
            nonlocal staging
            config_path = Path(command[command.index("--config") + 1])
            config = json.loads(config_path.read_text())
            self.assertIn("RJCC", (cwd / "airport-extra-codes.csv").read_text())
            calls.append(config["name"])
            self.assertNotIn("NOTAM_S2019_ACCOUNT_ID", env)
            self.assertNotIn("NOTAM_S2019_PASSWORD", env)
            self.assertNotIn("fictional-password", str(command))
            self.assertNotIn("fictional-account", str(command))
            self.assertEqual(env["CLOUDFLARE_API_TOKEN"], "fictional-token")
            self.assertTrue(check)
            self.assertEqual(cwd, config_path.parent)
            if len(calls) == 1:
                self.assertNotIn("--secrets-file", command)
            else:
                secrets = Path(command[command.index("--secrets-file") + 1])
                staging = secrets.parent
                self.assertFalse(secrets.is_relative_to(cwd))
                self.assertEqual(stat.S_IMODE(secrets.stat().st_mode), 0o600)
                self.assertEqual(json.loads(secrets.read_text()), {
                    "ACCOUNT_ID": "fictional-account", "PASSWORD": "fictional-password"})
                raise subprocess.CalledProcessError(1, command)

        with (patch.object(deployment.subprocess, "run", side_effect=wrangler),
              patch.object(deployment, "reconcile_route")):
            with self.assertRaises(subprocess.CalledProcessError):
                deployment.run(dict(self.settings, NOTAM_OPERATION="private", NOTAM_S2019_DAILY_LIMIT="6"),
                               Path("/test/wrangler"))
        self.assertEqual(calls, ["navmate-notam-airport-parser", "navmate-notam-airports"])
        self.assertIsNotNone(staging)
        self.assertFalse(staging.exists())

    def test_validate_never_uploads_credentials_or_workers(self):
        with patch.object(deployment.subprocess, "run") as wrangler:
            deployment.run(dict(self.settings, NOTAM_OPERATION="validate"), Path("/test/wrangler"))
        self.assertEqual(wrangler.call_count, 2)
        for call in wrangler.call_args_list:
            self.assertIn("--dry-run", call.args[0])
            self.assertNotIn("--secrets-file", call.args[0])
            self.assertNotIn("CLOUDFLARE_API_TOKEN", call.kwargs["env"])

    def test_removes_only_exact_owned_route_and_keeps_legacy(self):
        zone = {"id": "a" * 32, "name": "yuto24.com",
                "account": {"id": self.settings["CLOUDFLARE_ACCOUNT_ID"]}}
        old = {"id": "b" * 32, "pattern": "navmate.yuto24.com/api/notam/*", "script": "autonavlog-notam"}
        new = {"id": "c" * 32, "pattern": deployment.ROUTE["pattern"], "script": "navmate-notam-airports"}
        other = {"id": "d" * 32, "pattern": deployment.ROUTE["pattern"], "script": "another-worker"}
        with patch.object(deployment, "cf_api", side_effect=[[zone], [old, new, other], {}, [old, other]]) as api:
            deployment.reconcile_route("disable", new["script"], self.settings)
        deletions = [call.args[1] for call in api.call_args_list if call.args[0] == "DELETE"]
        self.assertEqual(deletions, [f"/zones/{zone['id']}/workers/routes/{new['id']}"])
        with patch.object(deployment, "cf_api", side_effect=[[zone], [new]]) as api:
            with self.assertRaises(deployment.ConfigError):
                deployment.reconcile_route("private", new["script"], self.settings)
        self.assertFalse(any(call.args[0] == "DELETE" for call in api.call_args_list))

    def test_omitted_secrets_do_not_start_deploy(self):
        with patch.object(deployment.subprocess, "run") as wrangler:
            with self.assertRaises(deployment.ConfigError):
                deployment.run(dict(self.settings, NOTAM_OPERATION="private", NOTAM_S2019_ACCOUNT_ID=""),
                               Path("/test/wrangler"))
        wrangler.assert_not_called()


if __name__ == "__main__":
    unittest.main()
