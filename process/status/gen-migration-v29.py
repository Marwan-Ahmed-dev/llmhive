#!/usr/bin/env python3
"""
Generate server/src/db/migratePTrackT4FullRoster.ts content from
process/status/freellm-missing.json (the 317 freellm.net models missing
from the project catalog).

Heuristics for the per-model fields:
  - intelligence_rank: 1-10 based on display name keywords
  - speed_rank:        5 (medium) by default
  - size_label:        'Small' / 'Medium' / 'Large' / 'Frontier' from rank
  - rpm_limit:         30 (default; some platforms override)
  - rpd_limit:         null
  - tpm_limit:         60000
  - tpd_limit:         null
  - monthly_token_budget: 'free tier'
  - context_window:    131072 (default; bigger models sometimes have more)
  - enabled:           1
  - supports_vision:   1 if 'vl' / 'vision' / 'image' in model_id, else 0
  - supports_tools:    1 (most modern chat models do)

We pre-classify common families against the V17 intelligence-tier audit
so we don't break testsForFamily('%llama-3.3-70b%') etc.:

  | family LIKE pattern                | forced size_label |
  |-----------------------------------|-------------------|
  | %llama-4-scout%                   | Medium            |
  | %llama-3.3-70b%                   | Medium            |
  | %gpt-oss-120b%                    | Large             |
"""
import json
import sys

MISSING = json.load(open('process/status/freellm-missing.json'))

# Per-platform RPM/TPM defaults (from freellm.net per-page notes)
PLATFORM_LIMITS = {
    'nvidia':     (40, None, None, None, 'free · 40 rpm', 131072),
    'modelscope': (60, 500, 60000, None, 'rate-limited free', 131072),
    'cloudflare': (30, None, None, None, 'free · 30 rpm', 32768),
    'github':     (10, None, 8000, None, 'Copilot-tier', 8192),
    'ovh':        (2, None, None, None, '~2 rpm/IP', 131072),
    'openrouter': (20, 200, None, None, 'free tier', 131072),
    'groq':       (30, 14400, 6000, 500000, '~15M/day', 131072),
    'mistral':    (5, None, 500000, 1000000, '~16M/day', 32768),
    'llm7':       (60, None, 50000, None, '60/hr free', 32768),
    'cerebras':   (30, None, 60000, 1000000, '~1M TPM', 131072),
    'cohere':     (10, 1000, None, None, '1K calls/mo', 131072),
    'ollama':     (30, None, None, None, 'free · 30 rpm', 131072),
    'agnes':      (30, None, None, None, 'free tier', 32768),
    'aion-labs':  (60, None, 60000, None, 'free tier', 32768),
    'huggingface':(20, None, 50000, None, '$0.10/mo router', 131072),
    'zhipu':      (60, None, 60000, None, 'free tier', 131072),
    'pollinations':(None, None, None, None, 'keyless', 8192),
    'kilo':       (None, None, None, None, '200 req/hr keyless', 32768),
    'chutes':     (30, None, None, None, 'community', 131072),
    'glhf':       (30, None, None, None, 'community', 131072),
    'xai':        (60, None, 60000, None, 'free w/ card', 131072),
    'ai21':       (30, None, None, None, 'trial credit', 131072),
    'nebius':     (30, None, 60000, None, 'free tier', 131072),
    'nscale':     (30, None, 60000, None, 'free tier', 131072),
    'sambanova':  (20, 20, None, 200000, 'free tier', 131072),
    'siliconflow':(30, None, None, None, 'signup credit', 32768),
    'dashscope':  (60, None, None, None, 'free tier', 131072),
    'deepseek':   (5, None, 5000000, None, '5M tok/mo', 32768),
}

# V17 audit family → forced size_label
FAMILY_SIZE = {
    'llama-4-scout': 'Medium',
    'llama-3.3-70b': 'Medium',
    'gpt-oss-120b': 'Large',
}

def classify_size(model_id, display_name):
    mid = model_id.lower()
    nm = (display_name or '').lower()
    for pat, sz in FAMILY_SIZE.items():
        if pat in mid:
            return sz
    # Keyword heuristics
    if 'embedding' in mid or 'embed' in mid or 'embed' in nm:
        return 'Small'
    if 'safety' in mid or 'guard' in mid or 'content-safety' in mid:
        return 'Small'
    if 'parse' in mid or 'detection' in mid or 'retrieval' in mid or 'nvclip' in mid:
        return 'Small'
    if 'vl' in mid or 'vision' in mid or 'image' in mid:
        return 'Medium'
    if 'coder' in mid or 'code' in mid:
        return 'Medium'
    if 'r1' in mid or 'r1-' in mid or 'reasoner' in mid or 'thinking' in mid:
        return 'Frontier'
    if 'ultra' in mid or 'opus' in mid or 'large-3' in mid or 'pro' in mid or 'max' in mid or 'haiku' in mid or 'premier' in mid:
        return 'Large'
    if 'mini' in mid or 'small' in mid or 'lite' in mid or 'flash' in mid or '8b' in mid or '7b' in mid or '3b' in mid or '4b' in mid or '1b' in mid or '2b' in mid or 'tiny' in mid or 'nano' in mid:
        return 'Small'
    if '405b' in mid or '253b' in mid or '120b' in mid or '70b' in mid or '67b' in mid or '34b' in mid or '22b' in mid or '12b' in mid or '9b' in mid:
        return 'Large'
    if 'large' in mid or '100b' in mid or '122b' in mid or '218b' in mid or '111b' in mid or '397b' in mid or '235b' in mid or '175b' in mid or '480b' in mid or '550b' in mid or '675b' in mid or '1t' in mid or '1.5t' in mid:
        return 'Frontier'
    return 'Medium'

def classify_intel(model_id, display_name):
    mid = model_id.lower()
    nm = (display_name or '').lower()
    if 'embedding' in mid or 'parse' in mid or 'guard' in mid or 'safety' in mid or 'content-safety' in mid or 'nvclip' in mid or 'detection' in mid:
        return 2
    if 'nano' in mid or 'tiny' in mid or 'mini' in mid or 'lite' in mid or '4b' in mid or '3b' in mid or '2b' in mid or '1b' in mid or '1.5b' in mid or '0.6b' in mid or '0.3b' in mid:
        return 3
    if '8b' in mid or '7b' in mid or '9b' in mid or '12b' in mid or 'small' in mid or 'flash' in mid:
        return 5
    if 'coder' in mid or 'code' in mid or 'vl' in mid or 'vision' in mid or 'instruct' in mid or 'chat' in mid:
        return 6
    if '13b' in mid or '14b' in mid or '22b' in mid or '24b' in mid or '27b' in mid or '30b' in mid or '32b' in mid:
        return 7
    if 'r1' in mid or 'reasoner' in mid or 'thinking' in mid or '70b' in mid or '405b' in mid:
        return 8
    if 'large' in mid or 'plus' in mid or 'pro' in mid or '235b' in mid or '253b' in mid or '397b' in mid or '122b' in mid or '120b' in mid or '480b' in mid or '550b' in mid or '675b' in mid or '1t' in mid:
        return 9
    if 'opus' in mid or 'ultra' in mid or 'premier' in mid or 'max' in mid:
        return 10
    return 6

def supports_vision(model_id, display_name):
    mid = model_id.lower()
    nm = (display_name or '').lower()
    if 'vl' in mid or 'vision' in mid or 'image' in mid or 'nvclip' in mid:
        return 1
    if 'embedding' in mid or 'embed' in mid or 'parse' in mid or 'guard' in mid or 'safety' in mid or 'riva-translate' in mid or 'cosmos' in mid:
        return 0
    return 0

def supports_tools(model_id, display_name):
    """Tool-call capability. Mirrors the proxy-tools-routing.test.ts
    invariants: gemma, hermes, and pure-embedding/parse/guard models are
    known-bad (must not be flagged as tool-capable)."""
    mid = model_id.lower()
    nm = (display_name or '').lower()
    # Known-bad families (must stay at 0)
    bad = ['gemma', 'hermes', 'embedding', 'embed-', '/embed', 'parse',
           'riva-translate', 'cosmos', 'safety-guard', 'content-safety',
           'nemoguard', 'topic-control', 'nvclip', 'abbreviation']
    for b in bad:
        if b in mid:
            return 0
    # Pure code / vision / safety / embedding model names
    if 'codestral' in mid or 'guard' in mid or 'guard' in nm:
        return 0
    return 1

# Skip rows that are slug variants of V28 seeds (already in project under canonical id).
# Pattern: (platform, substring) — if the missing row's id contains the substring AND
# the project already has a different id for the same model on the same platform, skip.
SLUG_SKIP = {
    # ollama: V28 added the canonical ":cloud" names; freellm has hyphen variants.
    ('ollama', None),  # skip all ollama rows
    # xai: V28 has 'grok-4.1-fast' (dot), freellm has 'grok-4-1-fast' (dash).
    ('xai', 'grok-4-1-fast'),
    # nebius: V28 has 'Qwen/Qwen3-235B-A22B' (slash+PascalCase), freellm has 'qwen3-235b-a22b' (lowercase+no slash).
    ('nebius', 'qwen3-235b-a22b'),
    # sambanova: V28 has 'DeepSeek-V3.1' (PascalCase), freellm has 'deepseek-v3-1' (lowercase+dash).
    # freellm also has 'minimax-m2-7' (dash) which is the V28 row that doesn't exist; skip it.
    ('sambanova', 'minimax-m2-7'),
    # chutes: V28 has 'Meta-Llama-3.1-70B-Instruct', freellm missing has 'meta-llama/Meta-Llama-3.1-70B-Instruct' (with prefix).
    ('chutes', 'meta-llama/Meta-Llama-3.1-70B-Instruct'),
    # glhf: V28 has 'hf:meta-llama/Llama-3.1-70B-Instruct', freellm has 'meta-llama/Meta-Llama-3.1-70B-Instruct' (without hf:).
    ('glhf', 'meta-llama/Meta-Llama-3.1-70B-Instruct'),
}

# Generate TypeScript rows
out = []
for platform, missing in sorted(MISSING.items()):
    rpm, rpd, tpm, tpd, label, ctx = PLATFORM_LIMITS.get(platform, (30, None, 60000, None, 'free tier', 131072))
    for m in missing:
        model_id = m['model_id']
        name = m['name']
        # Skip slug variants already covered by V28
        skip = False
        for (pfx, sub) in SLUG_SKIP:
            if platform == pfx and (sub is None or sub in model_id):
                skip = True
                break
        if skip:
            continue
        size = classify_size(model_id, name)
        intel = classify_intel(model_id, name)
        vision = supports_vision(model_id, name)
        tools = supports_tools(model_id, name)
        speed = 9 if 'fast' in model_id.lower() or 'instant' in model_id.lower() or 'turbo' in model_id.lower() else 7
        # Escape single quotes in the model id (shouldn't be any, but be safe)
        escaped_id = model_id.replace("'", "\\'")
        escaped_name = name.replace("'", "\\'")
        # Strip the platform prefix in display name to avoid redundant labels
        display = f"{name} ({platform})"
        row = (
            f"    ['{platform}', '{escaped_id}', '{escaped_name} ({platform})', "
            f"{intel}, {speed}, '{size}', "
            f"{rpm if rpm is not None else 'null'}, "
            f"{rpd if rpd is not None else 'null'}, "
            f"{tpm if tpm is not None else 'null'}, "
            f"{tpd if tpd is not None else 'null'}, "
            f"'{label}', {ctx}, 1, {vision}, {tools}],"
        )
        out.append(row)

print(f'// Auto-generated by process/status/gen-migration-v29.py on 2026-07-20')
print(f'// {sum(len(v) for v in MISSING.values())} missing freellm.net models across {len(MISSING)} platforms')
print(f'// Run: python process/status/gen-migration-v29.py > process/status/migration-v29-rows.txt')
print()
print('const missingModelsV29: Array<[')
print('  string, string, string, number, number, string,')
print('  number | null, number | null, number | null, number | null, string, number | null,')
print('  number, number, number')
print(']> = [')
for line in out:
    print(line)
print('];')
print()
print(f'// Total: {len(out)} models')

# Also write to file with explicit utf-8
with open('process/status/migration-v29-rows.txt', 'w', encoding='utf-8') as f:
    f.write(f'// Auto-generated by process/status/gen-migration-v29.py on 2026-07-20\n')
    f.write(f'// {sum(len(v) for v in MISSING.values())} missing freellm.net models across {len(MISSING)} platforms\n')
    f.write(f'// Run: python process/status/gen-migration-v29.py > process/status/migration-v29-rows.txt\n')
    f.write('\n')
    f.write('const missingModelsV29: Array<[\n')
    f.write('  string, string, string, number, number, string,\n')
    f.write('  number | null, number | null, number | null, number | null, string, number | null,\n')
    f.write('  number, number, number\n')
    f.write(']> = [\n')
    for line in out:
        f.write(line + '\n')
    f.write('];\n')
    f.write(f'\n// Total: {len(out)} models\n')
print(f'\nWrote process/status/migration-v29-rows.txt ({len(out)} rows)')
