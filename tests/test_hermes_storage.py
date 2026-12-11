import concurrent.futures
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))


class ProfileStoreTests(unittest.TestCase):
    def setUp(self):
        from studio.storage import ProfileStore
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = ProfileStore(self.root / "one")

    def test_concurrent_transactions_merge_instead_of_replacing_stale_snapshots(self):
        from studio.storage import ProfileStore
        def increment(_):
            store = ProfileStore(self.root / "one")
            def update(state):
                state["count"] = state.get("count", 0) + 1
            store.transaction(update)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
            list(executor.map(increment, range(60)))
        self.assertEqual(self.store.read(), {"count": 60})
        self.assertEqual(ProfileStore(self.root / "two").read(), {})

    @unittest.skipUnless(os.name == "nt", "Windows byte-range locking")
    def test_contended_empty_lock_retries_without_writing_locked_byte(self):
        import msvcrt
        from studio.storage import StoreError, file_lock
        path = self.root / "empty.lock"
        with path.open("w+b", buffering=0) as owner:
            msvcrt.locking(owner.fileno(), msvcrt.LK_NBLCK, 1)
            try:
                with self.assertRaises(StoreError) as raised:
                    with file_lock(path, timeout=0.03):
                        self.fail("A second owner acquired the lock")
                self.assertEqual(raised.exception.code, "state_busy")
            finally:
                owner.seek(0)
                msvcrt.locking(owner.fileno(), msvcrt.LK_UNLCK, 1)
        with file_lock(path, timeout=0.03):
            self.assertTrue(path.exists())

    def test_failed_transaction_keeps_original_bytes(self):
        self.store.transaction(lambda state: state.update({"kept": {"unknown": True}}))
        original = self.store.path.read_bytes()
        def fail(state):
            state.clear()
            raise RuntimeError("do not commit")
        with self.assertRaises(RuntimeError):
            self.store.transaction(fail)
        self.assertEqual(self.store.path.read_bytes(), original)

    def test_corrupt_duplicate_or_nonfinite_state_is_never_repaired_to_empty(self):
        from studio.storage import StoreError
        self.store.directory.mkdir(parents=True)
        for raw in (b'{broken', b'[]', b'{"a":1,"a":2}', b'{"a":NaN}'):
            self.store.path.write_bytes(raw)
            with self.subTest(raw=raw), self.assertRaises(StoreError):
                self.store.transaction(lambda state: state.update({"lost": True}))
            self.assertEqual(self.store.path.read_bytes(), raw)

    def test_non_json_callback_output_cannot_replace_good_state(self):
        from studio.storage import StoreError
        self.store.transaction(lambda state: state.update({"kept": 1}))
        with self.assertRaises(StoreError):
            self.store.transaction(lambda state: state.update({"bad": float("nan")}))
        self.assertEqual(json.loads(self.store.path.read_text()), {"kept": 1})


if __name__ == "__main__":
    unittest.main()
