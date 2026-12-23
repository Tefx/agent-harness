"""Run the Rex /btw side-chat extension harness against the installed Pi SDK."""


def test_btw_extension_runtime_harness(run_node_harness) -> None:
    run_node_harness("btw.test.mjs")
