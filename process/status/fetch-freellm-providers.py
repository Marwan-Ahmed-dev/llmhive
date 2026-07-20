#!/usr/bin/env python3
"""Fetch https://freellm.net/providers/ and extract the providers JSON blob.

The data is embedded in a `data-provider-import-data="..."` attribute on
an HTML element. The attribute value is a JSON object with provider keys
as top-level keys (openrouter, chutes-ai, nvidia-nim, etc.), each
containing {name, endpoint, model, homepage, models: [...]}.

Format: HTML-attribute value, so all double quotes are encoded as &#34;.
"""
import urllib.request
import json
import re
import sys
import html

req = urllib.request.Request(
    'https://freellm.net/providers/',
    headers={'User-Agent': 'Mozilla/5.0 (llmhive audit)'},
)
raw = urllib.request.urlopen(req, timeout=30).read()
try:
    text = raw.decode('utf-8')
except UnicodeDecodeError:
    text = raw.decode('latin-1')

# Find the data-provider-import-data attribute start
marker = 'data-provider-import-data="'
idx = text.find(marker)
if idx == -1:
    print('data-provider-import-data attribute not found', file=sys.stderr)
    sys.exit(1)

start = idx + len(marker)
# Find the matching closing quote, respecting no HTML entities inside
# attribute (but the attribute itself uses &#34; for the closing quote,
# so we need to look for &quot; or the unescaped " after the JSON object).

# The structure is: attr="JSON"  where JSON may contain &#34; for inner
# double quotes. So we look for the closing &quot; (or just the next ").
# Simple approach: find the next &quot; after start, but watch out for
# &#34; sequences that might be inside JSON strings.

# Simpler: use a regex to extract the attribute value. The attribute value
# is JSON, so it starts with { and ends with }. We can balance braces.
i = start
depth = 0
in_string = False
escape = False
end = None
while i < len(text):
    ch = text[i]
    if in_string:
        if escape:
            escape = False
        elif ch == '\\':
            escape = True
        elif ch == '"' or (ch == '&' and text[i:i+5] == '&#34;'):
            in_string = False
    else:
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                end = i + 1
                break
        elif ch == '"' or (ch == '&' and text[i:i+5] == '&#34;'):
            in_string = True
    i += 1

if end is None:
    print('Could not find end of data-provider-import-data', file=sys.stderr)
    sys.exit(1)

attr = text[start:end]
# Decode HTML entities
decoded = html.unescape(attr)
try:
    providers = json.loads(decoded)
except json.JSONDecodeError as e:
    print(f'JSON parse error: {e}', file=sys.stderr)
    print(f'Decoded first 200 chars: {decoded[:200]!r}', file=sys.stderr)
    sys.exit(1)

total = sum(len(p.get('models', [])) for p in providers.values())
print(f'Parsed {len(providers)} providers, {total} total models')
with open('process/status/freellm-providers.json', 'w') as f:
    json.dump(providers, f, indent=2)
print('Wrote process/status/freellm-providers.json')
