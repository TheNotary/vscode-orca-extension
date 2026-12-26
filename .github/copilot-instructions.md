## Running Tests

Capture noisy test output in a temporary log, preserve the test exit code, and print only source/test lines with file locations for assessment:

```sh
npm test > /tmp/orca-test.log 2>&1
exit_code=$?
rg -n --no-heading '(^|[[:space:]])[^[:space:]]+\.(ts|tsx|js|mjs|json)(:[0-9]+){1,2}' /tmp/orca-test.log || true
exit "$exit_code"
```

Use `tail -n 50 /tmp/orca-test.log` separately when the overall pass/fail summary is needed; do not replace the final `exit "$exit_code"`, since the filtered command must retain the test result.
