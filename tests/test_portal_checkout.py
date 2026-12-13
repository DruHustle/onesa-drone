"""Keep the optional Portal credential out of application and fork code."""

from pathlib import Path
import re
import unittest


WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/portal-acceptance.yml"


class PortalCheckoutTests(unittest.TestCase):
    def test_only_pinned_portal_sources_share_the_checkout_input(self):
        text = WORKFLOW.read_text()
        self.assertIn("permissions:\n  contents: read\n", text)
        self.assertNotIn("pull_request_target", text)
        self.assertNotIn("continue-on-error", text)
        self.assertEqual(text.count("secrets."), 1)
        self.assertEqual(text.count("token:"), 2)
        self.assertEqual(text.count("persist-credentials: false"), 4)
        self.assertEqual(text.count("persist-credentials:"), 4)
        pinned = (
            "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\n"
            "        with:\n"
            "          repository: DruHustle/onesa-portal\n"
            "          ref: 464661b2501554dad31697b0ac581dbdd6989917\n"
            "          path: portal\n"
            "          persist-credentials: false\n"
        )
        self.assertEqual(text.count(pinned), 2)
        inputs = re.findall(re.escape(pinned) + r"(?: +#.*\n)* +token: (.*)", text)
        self.assertEqual(inputs, ["&portal_read >-", "*portal_read"])

    def test_private_access_requires_owner_and_canonical_source(self):
        text = WORKFLOW.read_text()
        policy = text.split("token: &portal_read >-", 1)[1].split("}}", 1)[0]
        # Match the complete trust predicate. Extra ORs or a token fallback must fail.
        expected = """
        ${{ (github.event.repository.private == false && github.token) ||
            (github.event.repository.private == true &&
            vars.ONESA_PRIVATE_HOSTED_VALIDATION_ENABLED == 'true' &&
            github.repository == 'DruHustle/onesa-drone' &&
            github.repository_id == '1436981316' &&
            github.actor == github.repository_owner &&
            github.triggering_actor == github.repository_owner &&
            ((github.event_name == 'pull_request' &&
            github.event.pull_request.head.repo.full_name == github.repository &&
            github.event.pull_request.head.repo.fork == false &&
            github.event.pull_request.user.login == github.repository_owner) ||
            (github.event_name == 'workflow_dispatch' &&
            contains(fromJSON('["refs/heads/dev","refs/heads/staging","refs/heads/main"]'), github.ref))) &&
            secrets.ONESA_PORTAL_CONTENTS_READ_TOKEN) || ''
        """
        self.assertEqual(policy.split(), expected.split())
