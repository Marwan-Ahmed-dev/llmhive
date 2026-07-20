#!/usr/bin/env python3
"""Remove the existing migratePTrackT4FullRoster from migrations.ts so
we can re-inject with the fixed supports_tools values."""
with open('server/src/db/migrations.ts', 'r', encoding='utf-8') as f:
    ts = f.read()

# Find the function start and end
start_marker = '\n\n/**\n * P-Track Tier 4 — full freellm.net roster'
if start_marker not in ts:
    print('Function not found')
    exit(0)

start = ts.find(start_marker)
# The function ends with the closing `}` followed by newline
# Find the next `}` after start that closes the function
depth = 0
i = start + 1
in_func = False
while i < len(ts):
    if ts[i] == '{':
        depth += 1
        in_func = True
    elif ts[i] == '}' and in_func:
        depth -= 1
        if depth == 0:
            i += 1
            break
    i += 1
end = i

# Remove the function
new_ts = ts[:start] + ts[end:]
print(f'Removed function from offset {start} to {end}')

# Also remove the call from the main runner
new_ts = new_ts.replace('\n  migratePTrackT4FullRoster(db);', '')

with open('server/src/db/migrations.ts', 'w', encoding='utf-8') as f:
    f.write(new_ts)
print('Done')
