import json
import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))


class ProcessTests(unittest.TestCase):
    def test_private_job_uses_stdin_and_output_is_parsed(self):
        from studio.process import run_json_process
        script = "import json,sys; job=json.load(sys.stdin); print(json.dumps({'args':sys.argv[1:],'value':job['secret']}))"
        result = run_json_process([sys.executable, "-c", script], {"secret": "private-value"}, timeout=3)
        self.assertEqual(result, {"args": [], "value": "private-value"})

    def test_timeout_kills_owned_process_without_returning_stderr(self):
        from studio.process import run_json_process
        from studio.errors import StudioError
        started = time.monotonic()
        with self.assertRaises(StudioError) as caught:
            run_json_process([sys.executable, "-c", "import sys,time; print('private-key',file=sys.stderr); time.sleep(20)"], {}, timeout=0.15)
        self.assertEqual(caught.exception.code, "timeout")
        self.assertNotIn("private-key", str(caught.exception))
        self.assertLess(time.monotonic() - started, 4)

    def test_cancellation_stops_execution_promptly(self):
        from studio.process import run_json_process
        from studio.errors import StudioError
        event = threading.Event()
        timer = threading.Timer(0.15, event.set)
        timer.start()
        self.addCleanup(timer.cancel)
        with self.assertRaises(StudioError) as caught:
            run_json_process([sys.executable, "-c", "import time; time.sleep(20)"], {}, timeout=5, cancel=event)
        self.assertEqual(caught.exception.code, "cancelled")

    def test_output_limit_and_duplicate_json_fail_closed(self):
        from studio.process import run_json_process
        from studio.errors import StudioError
        for script in ("print('x'*10000)", "print('{\"a\":1,\"a\":2}')"):
            with self.subTest(script=script), self.assertRaises(StudioError):
                run_json_process([sys.executable, "-c", script], {}, timeout=3, max_output=512)


if __name__ == "__main__":
    unittest.main()
