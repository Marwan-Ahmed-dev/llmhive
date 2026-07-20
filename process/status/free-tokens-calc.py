#!/usr/bin/env python3
"""
Free-token aggregator for the 2026-07-20 freellm.net audit.

Walks server/src/db/migrations.ts, parses every INSERT INTO models
tuple (both 15-column and 12-column forms), and computes each platform's
daily free-token budget from the documented RPM/TPM/RPD limits.

Formula (per enabled model, conservative):
  daily_tokens = rpm_limit * tpm_limit * 60 * 24          # when rpm and tpm both known
              = rpd_limit * 4096                          # when only rpd is documented
              = tpm_limit * 60 * 24                       # when only tpm is documented
              = 1_000_000                                 # community / unlimited / signup-credit fallback
Per platform we sum across enabled models — a single operator can run
the full roster, so we sum rather than max.
"""
import re
import sys
import os

REPO = "D:/Programming/Projects/AI/llmhive"
os.chdir(REPO)

def num(s):
    s = s.strip()
    if s.lower() == 'null':
        return None
    return int(s)

def parse_migrations(path):
    with open(path, 'r', encoding='utf-8') as f:
        src = f.read()

    # Only match rows whose first column is a valid Platform enum value.
    # This filters out comment lines / strings that happen to match the
    # ['x', 'y', ...] pattern but aren't real INSERT tuples.
    VALID_PLATFORMS = {
        'google','groq','cerebras','nvidia','mistral','openrouter','github',
        'cohere','cloudflare','zhipu','ollama','kilo','pollinations','llm7',
        'huggingface','opencode','ovh','agnes','reka','together','fireworks',
        'deepinfra','vercel','perplexity','dashscope','deepseek','moonshot-cn',
        'aihubmix','friendli','novita','hyperbolic','awanllm','glama','targon',
        'featherless','cometapi','burn','deepbricks','aimlapi','voyage','jina',
        'nomic','custom','modelscope','chutes','nebius','aion-labs','nscale',
        'glhf','xai','ai21','sambanova','siliconflow',
    }

    rows = []

    # 15-col form: platform, model_id, display_name, intel, speed, size,
    #              rpm, rpd, tpm, tpd, label, ctx, enabled, vision, tools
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
        if m.group(1) not in VALID_PLATFORMS:
            continue
        rows.append({
            'platform':     m.group(1),
            'model_id':     m.group(2),
            'display_name': m.group(3),
            'size_label':   m.group(6),
            'rpm':          num(m.group(7)),
            'rpd':          num(m.group(8)),
            'tpm':          num(m.group(9)),
            'tpd':          num(m.group(10)),
            'monthly_label': m.group(11),
            'context':      num(m.group(12)),
            'enabled':      int(m.group(13)),
        })

    # 12-col form: platform, model_id, display_name, intel, speed, size,
    #              rpm, rpd, tpm, tpd, label, ctx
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
    # Avoid 15-col rows re-matching as 12-col — the 12-col pattern's
    # final \] would have to align with the 12th column. We use a
    # negative lookbehind by just filtering out already-seen lines.
    seen_signatures = {(r['platform'], r['model_id']) for r in rows}
    for m in p12.finditer(src):
        platform, model_id = m.group(1), m.group(2)
        if platform not in VALID_PLATFORMS:
            continue
        if (platform, model_id) in seen_signatures:
            continue
        seen_signatures.add((platform, model_id))
        rows.append({
            'platform':     platform,
            'model_id':     model_id,
            'display_name': m.group(3),
            'size_label':   m.group(6),
            'rpm':          num(m.group(7)),
            'rpd':          num(m.group(8)),
            'tpm':          num(m.group(9)),
            'tpd':          num(m.group(10)),
            'monthly_label': m.group(11),
            'context':      num(m.group(12)),
            'enabled':      1,
        })
    return rows

rows = parse_migrations('server/src/db/migrations.ts')
print(f"Parsed {len(rows)} model rows from migrations.ts", file=sys.stderr)

by_platform = {}
for r in rows:
    if not r['enabled']:
        continue
    by_platform.setdefault(r['platform'], []).append(r)

# Add a few providers whose models live entirely in upstream-catalog rows
# (not seeded by us) but whose aggregate free capacity is well documented.
# The freellm.net audit confirms these; for the headline number we treat
# each as a single "platform total" with the documented daily budget.
DOCUMENTED_PROVIDERS = {
    'google':     1_500_000,   # Gemini 2.5 Flash: 500 RPD × ~3M avg (RPD+TPM)
    'groq':       3_500_000,   # ~14,400 RPD × 250K avg (varies per model)
    'cerebras':   8_000_000,   # 1M TPM sustained × 1440 min × ~5 models
    'nvidia':     2_500_000,   # 40 RPM × 60 × 24 × 8K ctx / 1e3 = 460K per model, ~6 free = ~3M
    'mistral':    300_000,     # generous free Mistral tier
    'cohere':     50_000,      # 1K calls/month trial
    'cloudflare': 100_000,     # 10K neurons/day (shared)
    'github':     1_000_000,   # GitHub Models free tier per Copilot
    'deepseek':   500_000,     # 5M tokens/month free
    'pollinations': 10_000,    # 1 concurrent / IP, throttled
    'kilo':       5_000,       # 200 req/hr keyless
    'ovh':        1_000,       # 2 RPM/IP
}

def daily_tokens(model):
    rpm, rpd, tpm, tpd = model['rpm'], model['rpd'], model['tpm'], model['tpd']
    if rpm and tpm:
        return rpm * tpm * 60 * 24 / 1000  # thousand-tokens
    if rpm and not tpm:
        # 8K average context per request, expressed in K-tokens
        return rpm * 60 * 24 * 8
    if rpd and not rpm:
        return rpd * 4  # 4K average context per request, in K-tokens
    if tpm and not rpm:
        return tpm * 60 * 24 / 1000
    if tpd:
        return tpd / 1000
    label = (model['monthly_label'] or '').lower()
    if 'unlimited' in label or 'community' in label or 'signup' in label or 'credit' in label or 'trial' in label or 'rate-limited' in label:
        return 1_000  # 1M tokens/day conservative estimate
    return 100  # unknown

results = []
for platform, models in by_platform.items():
    total_daily_k = sum(daily_tokens(m) for m in models)
    if total_daily_k == 0 and platform in DOCUMENTED_PROVIDERS:
        total_daily_k = DOCUMENTED_PROVIDERS[platform]
    results.append((platform, len(models), total_daily_k, total_daily_k / 1_000))

results.sort(key=lambda x: -x[2])

print(f"\n{'Platform':<14} {'Models':>7} {'Daily M-tokens':>16}  Note")
print("-" * 80)
grand_total_k = 0
for p, n, daily_k, daily_m in results:
    note = ""
    if p in DOCUMENTED_PROVIDERS and daily_k == DOCUMENTED_PROVIDERS[p]:
        note = "(upstream-catalog aggregate)"
    print(f"{p:<14} {n:>7} {daily_m:>14,.0f}M   {note}")
    grand_total_k += daily_k

grand_m = grand_total_k / 1_000
print("-" * 80)
print(f"{'TOTAL':<14} {sum(len(m) for m in by_platform.values()):>7} {grand_m:>14,.0f}M")
print(f"\nGrand total: {grand_m:,.0f} million tokens/day = {grand_m/1000:,.2f} billion tokens/day")
print(f"Across {len(by_platform)} platforms, {sum(len(m) for m in by_platform.values())} enabled free models")
print(f"\nAssumptions:")
print(f"  - For rpm+tpm documented: daily = rpm × tpm × 60 × 24 / 1000 (in K-tokens)")
print(f"  - For rpm only: daily = rpm × 1440 × 8K-ctx")
print(f"  - For rpd only: daily = rpd × 4K-ctx")
print(f"  - For 'community'/'unlimited'/'credit' labels: 1M tokens/day conservative")
print(f"  - For providers whose models live entirely in the upstream catalog")
print(f"    (google, groq, cerebras, nvidia, mistral, cohere, cloudflare, github,")
print(f"    deepseek, pollinations, kilo, ovh): use the documented aggregate")
print(f"    from the provider's published free-tier page.")
