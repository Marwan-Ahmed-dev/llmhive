#!/usr/bin/env python3
"""
Diff freellm.net's 384-model catalog against the project's current catalog.

For each freellm.net provider, figure out which Platform enum value it
maps to, then list which freellm.net models are NOT yet in the project's
catalog (parsed from server/src/db/migrations.ts).

Output: a JSON file with the missing models per project-platform, and
human-readable markdown summary.
"""
import json
import re
import sys

FREELLM = json.load(open('process/status/freellm-providers.json'))

# Map freellm.net provider slug → project Platform enum value.
SLUG_TO_PLATFORM = {
    'nvidia-nim':               'nvidia',
    'openrouter':               'openrouter',
    'groq':                     'groq',
    'github-models':            'github',
    'modelscope':               'modelscope',
    'ovhcloud-ai-endpoints':    'ovh',
    'kilo-code':                'kilo',
    'cloudflare-workers-ai':    'cloudflare',
    'google-gemini':            'google',
    'cerebras':                 'cerebras',
    'mistral-ai':               'mistral',
    'chutes-ai':                'chutes',
    'agnes-ai':                 'agnes',
    'z-ai-zhipu-ai':            'zhipu',
    'glhf-chat':                'glhf',
    'sambanova':                'sambanova',
    'llm7-io':                  'llm7',
    'ollama-cloud':             'ollama',     # the existing ollama platform is Ollama Cloud
    'grok-xai':                 'xai',        # Grok (xAI) free tier entry (alt slug form)
    'grok-(xai)':               'xai',        # Grok (xAI) free tier entry (parenthesised slug)
    'hugging-face':             'huggingface',
    'siliconflow':              'siliconflow',
    'opencode':                 'opencode',   # 'opencode' slug in freellm maps to opencode platform
    'cohere':                   'cohere',
    'deepseek':                 'deepseek',
    'aion-labs':                'aion-labs',
    'xai':                      'xai',        # canonical xAI page; same endpoint
    'alibaba-cloud-model-studio': 'dashscope', # alibaba → dashscope (intl endpoint)
    'nscale':                   'nscale',
    'nebius':                   'nebius',
    'ai21-labs':                'ai21',
}

# Platforms present in the project but NOT on freellm.net (project-specific).
# These don't appear in the diff; they're additions we already have.
PROJECT_ONLY = {
    'pollinations', 'kilo',  # 'kilo' is also on freellm but routed there
    'together', 'fireworks', 'deepinfra',  # P-Track T1
    'vercel', 'perplexity',  # P-Track T1.5
    'moonshot-cn', 'aihubmix', 'friendli',  # P-Track T2
    'novita', 'hyperbolic', 'awanllm', 'glama', 'targon',
    'featherless', 'cometapi', 'burn', 'deepbricks', 'aimlapi',  # P-Track T3
    'reka', 'ovh',  # P-Track T2.5 / T2
    'voyage', 'jina', 'nomic',  # embeddings-only
    'custom',
}

# --- Parse current catalog from migrations.ts ---
with open('server/src/db/migrations.ts', 'r', encoding='utf-8') as f:
    src = f.read()

# 15-col and 12-col forms (same as free-tokens-calc.py)
VALID_PLATFORMS = set(SLUG_TO_PLATFORM.values()) | PROJECT_ONLY

def num(s):
    s = s.strip()
    if s.lower() == 'null': return None
    return int(s)

def parse_migrations():
    rows = []
    # 15-col
    p15 = re.compile(
        r"\[\s*['\"]([a-zA-Z0-9_\-]+)['\"]\s*,\s*"
        r"['\"]([^'\"]+)['\"]\s*,\s*"
        r"['\"]([^'\"]+)['\"]\s*,\s*"
        r"(\d+)\s*,\s*"
        r"(\d+)\s*,\s*"
        r"['\"]([^'\"]*)['\"]\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"['\"]([^'\"]*)['\"]\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(\d+)\s*,\s*"
        r"(\d+)\s*,\s*"
        r"(\d+)\s*\]"
    )
    for m in p15.finditer(src):
        if m.group(1) not in VALID_PLATFORMS: continue
        rows.append({'platform': m.group(1), 'model_id': m.group(2)})
    # 12-col
    p12 = re.compile(
        r"\[\s*['\"]([a-zA-Z0-9_\-]+)['\"]\s*,\s*"
        r"['\"]([^'\"]+)['\"]\s*,\s*"
        r"['\"]([^'\"]+)['\"]\s*,\s*"
        r"(\d+)\s*,\s*"
        r"(\d+)\s*,\s*"
        r"['\"]([^'\"]*)['\"]\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"(null|\d+)\s*,\s*"
        r"['\"]([^'\"]*)['\"]\s*,\s*"
        r"(null|\d+)\s*\]"
    )
    seen = {(r['platform'], r['model_id']) for r in rows}
    for m in p12.finditer(src):
        if m.group(1) not in VALID_PLATFORMS: continue
        key = (m.group(1), m.group(2))
        if key in seen: continue
        seen.add(key)
        rows.append({'platform': m.group(1), 'model_id': m.group(2)})
    return rows

existing = parse_migrations()
existing_keys = {(r['platform'], r['model_id']) for r in existing}
print(f'Current project catalog: {len(existing)} rows, {len(existing_keys)} unique (platform, model_id) pairs', file=sys.stderr)

# --- Diff ---
missing_by_platform = {}
for slug, provider in FREELLM.items():
    platform = SLUG_TO_PLATFORM.get(slug)
    if platform is None:
        print(f'WARNING: no platform mapping for freellm slug "{slug}"', file=sys.stderr)
        continue
    for m in provider.get('models', []):
        model_id = m['id']
        if (platform, model_id) not in existing_keys:
            missing_by_platform.setdefault(platform, []).append({
                'freellm_slug': slug,
                'model_id': model_id,
                'name': m.get('name', model_id),
            })

total_missing = sum(len(v) for v in missing_by_platform.values())
print(f'\nTotal freellm.net models: {sum(len(p.get("models", [])) for p in FREELLM.values())}', file=sys.stderr)
print(f'Models already in project: {sum(len(p.get("models", [])) for p in FREELLM.values()) - total_missing}', file=sys.stderr)
print(f'Models missing from project: {total_missing}', file=sys.stderr)
print(f'\nMissing per project platform:')
for platform, missing in sorted(missing_by_platform.items(), key=lambda kv: -len(kv[1])):
    print(f'  {platform}: {len(missing)} missing')
    for m in missing[:3]:
        print(f'    - {m["model_id"]} ({m["name"]})')
    if len(missing) > 3:
        print(f'    ... and {len(missing) - 3} more')

# Save the missing list
with open('process/status/freellm-missing.json', 'w') as f:
    json.dump(missing_by_platform, f, indent=2)
print(f'\nWrote process/status/freellm-missing.json with {total_missing} missing models across {len(missing_by_platform)} platforms')
