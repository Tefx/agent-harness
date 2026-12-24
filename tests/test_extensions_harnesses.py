"""Run executable Pi extension harnesses as part of the public pytest suite."""

import pytest


@pytest.mark.parametrize("harness", [
    "btw.test.mjs",
    "extension_system_prompt.test.mjs",
    "provider_resilience.test.mjs",
    "reminder.test.mjs",
    "required_skill_router.test.mjs",
    "sticky_reader.test.mjs",
])
def test_extension_harness(run_node_harness, harness):
    run_node_harness(harness)
