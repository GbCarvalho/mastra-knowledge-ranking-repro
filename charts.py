# Charts for the proposal, from the bench's per-query output (static PNGs for the issue; the numbers are in the tables).
#   node bench.mjs queries-synthetic.json --json bench-synthetic.json
#   node bench.mjs queries-real-graded.json --json bench-real.json
#   python3 charts.py bench-synthetic.json bench-real.json charts/
import json, os, random, statistics, sys
from collections import Counter
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter

SURFACE, INK, INK2, MUTED, GRID, AXIS = '#fcfcfb', '#0b0b0b', '#52514e', '#898781', '#e1e0d9', '#c3c2b7'
TODAY, PROPOSED, BM25 = '#86b6ef', '#184f95', '#898781'   # before → after: one hue, two shades; the reference in gray
BETTER, WORSE, SAME = '#2a78d6', '#e34948', '#c3c2b7'
plt.rcParams.update({'font.family': ['Helvetica Neue', 'Arial', 'DejaVu Sans'], 'font.size': 10, 'text.color': INK,
                     'axes.labelcolor': INK2, 'xtick.color': MUTED, 'ytick.color': INK2, 'axes.edgecolor': AXIS,
                     'figure.facecolor': SURFACE, 'axes.facecolor': SURFACE, 'savefig.facecolor': SURFACE})

syn, real, out = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])), sys.argv[3]
os.makedirs(out, exist_ok=True)
data = {**syn, **real}
AG, WQ = 'real · agent query', "real · user's question"
T = next(k for k in real[AG]['per'] if k.startswith('today, mean'))
TF, P, W = 'today (LibSQLStore as shipped)', 'proposed order', 'workspace BM25'

def col(style, eng, j): return [r[j] for r in data[style]['per'][eng]]
def mean(xs): xs = [x for x in xs if x is not None]; return sum(xs) / len(xs)
def boot(a, b, n=4000):
    d = [y - x for x, y in zip(a, b) if x is not None and y is not None]; r = random.Random(7)
    m = sorted(sum(d[r.randrange(len(d))] for _ in d) / len(d) for _ in range(n))
    return m[int(.025 * n)], m[int(.975 * n)]
def clean(ax, grid='x'):
    for s in ('top', 'right', 'left', 'bottom'): ax.spines[s].set_visible(False)
    ax.grid(axis=grid, color=GRID, linewidth=0.8); ax.set_axisbelow(True); ax.tick_params(length=0)
def titled(fig, title, subtitle):
    fig.text(0.012, 0.975, title, fontsize=13, fontweight='bold', va='top')
    fig.text(0.012, 0.925, subtitle, fontsize=9.5, color=INK2, va='top')

# 1. where today is and where the proposal lands (absolute values)
ROWS = [('Real questions, graded', None, None, None),
        ('Agent query, 8 words · answer in top 5', AG, 1, '%'), ('Agent query, 8 words · nDCG@5', AG, 0, ''),
        ('Whole question, 21 words · answer in top 5', WQ, 1, '%'), ('Whole question, 21 words · nDCG@5', WQ, 0, ''),
        ('Synthetic queries', None, None, None),
        ('Keyword, 5 words · MRR@10', 'synthetic · keyword', 0, ''), ('Question, 21 words · MRR@10', 'synthetic · question', 0, ''),
        ('Paraphrase, 26 words · MRR@10', 'synthetic · paraphrase', 0, '')]
fmt = lambda v, unit: f'{v * 100:.0f}%' if unit == '%' else f'{v:.2f}'
fig, ax = plt.subplots(figsize=(9, 5.6)); clean(ax)
fig.subplots_adjust(left=0.31, right=0.83, top=0.83, bottom=0.14)
y = len(ROWS)
for label, style, j, unit in ROWS:
    y -= 1
    if style is None:
        ax.text(-0.02, y - 0.1, label.upper(), transform=ax.get_yaxis_transform(), ha='right', fontsize=8.5, color=MUTED, fontweight='bold'); continue
    ax.text(-0.02, y, label, transform=ax.get_yaxis_transform(), ha='right', va='center', fontsize=9.5, color=INK2)
    t, p, w = mean(col(style, T, j)), mean(col(style, P, j)), mean(col(style, W, j))
    lo, hi = min(data[style]['spread'][str(j)]), max(data[style]['spread'][str(j)])
    ax.plot([lo, hi], [y, y], color=TODAY, linewidth=9, alpha=0.35, solid_capstyle='round', zorder=1)
    ax.plot([t, p], [y, y], color=AXIS, linewidth=2, zorder=2)
    ax.plot([w], [y], marker='D', markersize=7, color=SURFACE, markeredgecolor=BM25, markeredgewidth=1.6, zorder=3)
    ax.plot([t], [y], 'o', markersize=9, color=TODAY, markeredgecolor=SURFACE, markeredgewidth=1.5, zorder=4)
    ax.plot([p], [y], 'o', markersize=9, color=PROPOSED, markeredgecolor=SURFACE, markeredgewidth=1.5, zorder=4)
    ax.annotate(fmt(t, unit), (min(t, lo), y), xytext=(-9, 0), textcoords='offset points', ha='right', va='center', fontsize=9, color=INK2)
    ax.annotate(fmt(p, unit), (max(p, w), y), xytext=(9, 0), textcoords='offset points', ha='left', va='center', fontsize=9, color=INK, fontweight='bold')
    a, b = boot(col(style, T, j), col(style, P, j)); d = p - t
    ax.text(1.02, y, f'{"+" if d >= 0 else ""}{d * 100:.0f} pts' if unit == '%' else f'{d:+.2f}', transform=ax.get_yaxis_transform(), va='center', fontsize=9.5, color=INK, fontweight='bold')
    ax.text(1.16, y, f'[{a * 100:.0f}, {b * 100:.0f}]' if unit == '%' else f'[{a:.2f}, {b:.2f}]', transform=ax.get_yaxis_transform(), va='center', fontsize=8.5, color=MUTED)
ax.text(1.02, len(ROWS) - 0.4, 'gain   95% CI', transform=ax.get_yaxis_transform(), fontsize=8.5, color=MUTED)
ax.set_xlim(-0.11, 1); ax.set_ylim(-0.7, len(ROWS) - 0.3); ax.set_yticks([]); ax.set_xticks([0, 0.2, 0.4, 0.6, 0.8, 1])
ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _: f'{v:g}'))
titled(fig, 'Where today stands, and where the proposal lands', 'Mastra docs as 486 Knowledge pages. Today is the mean of 200 random tie orders; the pale band is their range.')
handles = [plt.Line2D([], [], marker='o', linestyle='', markersize=9, color=TODAY, label='today'),
           plt.Line2D([], [], color=TODAY, linewidth=9, alpha=0.35, label='today, range over tie orders'),
           plt.Line2D([], [], marker='o', linestyle='', markersize=9, color=PROPOSED, label='proposed'),
           plt.Line2D([], [], marker='D', linestyle='', markersize=7, color=SURFACE, markeredgecolor=BM25, markeredgewidth=1.6, label='Workspace BM25 (reference)')]
fig.legend(handles=handles, loc='lower center', ncol=4, frameon=False, fontsize=9, bbox_to_anchor=(0.55, 0.0))
fig.savefig(f'{out}/1-today-and-proposed.png', dpi=170); plt.close(fig)

# 2. today's state: how many pages a query matches, by the number of words Knowledge reads
pts = [(w, m) for st in data for w, m in data[st]['matched']]
N = data[AG]['corpus']['pages']
fig, ax = plt.subplots(figsize=(9, 4.6)); clean(ax, 'y')
fig.subplots_adjust(left=0.08, right=0.97, top=0.80, bottom=0.13)
r = random.Random(3)
ax.scatter([w + r.uniform(-0.28, 0.28) for w, _ in pts], [m / N * 100 for _, m in pts], s=11, color=BETTER, alpha=0.22, linewidths=0)
xs = sorted({w for w, _ in pts}); med = [statistics.median(m / N * 100 for w2, m in pts if w2 == w) for w in xs]
ax.plot(xs, med, color=PROPOSED, linewidth=2.2, marker='o', markersize=5)
for w in (3, 5, 8, 16):
    if w in xs: v = med[xs.index(w)]; ax.annotate(f'{v:.0f}%', (w, v), xytext=(0, 9), textcoords='offset points', ha='center', fontsize=9, color=INK, fontweight='bold')
ax.set_xlim(0.4, 16.6); ax.set_ylim(0, 104); ax.set_xticks(range(1, 17))
ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f'{v:.0f}%'))
ax.set_xlabel('query words Knowledge reads (it keeps the first 16 distinct words)')
ax.text(16.4, 8, f'{len(pts)} queries · line: median', ha='right', fontsize=8.5, color=MUTED)
titled(fig, 'Today, a query of a few words already matches most pages', f'Share of the {N} pages that contain at least one query word, per query. Every match then competes on how many words it holds.')
fig.savefig(f'{out}/2-pages-matched-today.png', dpi=170); plt.close(fig)

# 3. per question: today against proposed, nDCG@5
fig, axs = plt.subplots(1, 2, figsize=(9, 5.2))
fig.subplots_adjust(left=0.08, right=0.98, top=0.76, bottom=0.12, wspace=0.22)
for ax, (style, name) in zip(axs, ((AG, 'Agent queries'), (WQ, 'Whole questions'))):
    clean(ax, 'both')
    pairs = list(zip(col(style, T, 0), col(style, P, 0)))
    groups = Counter((round(x, 2), round(y, 2)) for x, y in pairs)
    for (x, y), c in groups.items():
        color = BETTER if y > x + 0.005 else WORSE if y < x - 0.005 else SAME
        ax.scatter([x], [y], s=18 + 22 * (c - 1), color=color, alpha=0.75, linewidths=1, edgecolors=SURFACE, zorder=3)
    ax.plot([0, 1], [0, 1], color=AXIS, linewidth=1, zorder=1)
    better = sum(y > x + 1e-9 for x, y in pairs); worse = sum(y < x - 1e-9 for x, y in pairs)
    ax.text(0, 1.035, f'better {better}', transform=ax.transAxes, color=BETTER, fontsize=9.5, fontweight='bold')
    ax.text(0.27, 1.035, f'worse {worse}', transform=ax.transAxes, color=WORSE, fontsize=9.5, fontweight='bold')
    ax.text(0.50, 1.035, f'same {len(pairs) - better - worse}', transform=ax.transAxes, color=MUTED, fontsize=9.5, fontweight='bold')
    ax.text(1, 1.035, f'mean {mean([x for x, _ in pairs]):.2f} → {mean([y for _, y in pairs]):.2f}', transform=ax.transAxes, color=INK2, fontsize=9, ha='right')
    ax.set_xlim(-0.03, 1.03); ax.set_ylim(-0.03, 1.03); ax.set_aspect('equal')
    ax.set_xlabel('today (nDCG@5)'); ax.set_ylabel('proposed (nDCG@5)')
    ax.set_title(f'{name} ({len(pairs)})', loc='left', fontsize=10.5, color=INK, pad=24)
titled(fig, 'Per question: most move up, a few move down', 'Each dot is a question (bigger dot: several at the same spot). Above the diagonal, the proposal ranks better answers higher.')
fig.savefig(f'{out}/3-per-question.png', dpi=170); plt.close(fig)

# 4. how long are the pages that reach the top 3 (median and interquartile range, log scale)
SETS = [(AG, 'Agent query, 8 words'), (WQ, 'Whole question, 21 words'), ('synthetic · keyword', 'Keyword, 5 words'),
        ('synthetic · question', 'Question, 21 words'), ('synthetic · paraphrase', 'Paraphrase, 26 words')]
q = lambda xs, f: sorted(xs)[int(f * (len(xs) - 1))]
fig, ax = plt.subplots(figsize=(9, 4.9)); clean(ax)
fig.subplots_adjust(left=0.22, right=0.97, top=0.81, bottom=0.16)
c = data[AG]['corpus']
ax.axvspan(c['p25'], c['p75'], color=GRID, alpha=0.55, linewidth=0, zorder=0)
ax.axvline(c['median'], color=AXIS, linewidth=1.2, zorder=0)
ax.text(c['median'], len(SETS) - 0.35, f'corpus: median {c["median"] / 1000:.1f}k,\nmiddle half shaded', ha='center', fontsize=8.5, color=MUTED, va='bottom')
for k, (style, label) in enumerate(SETS):
    y = len(SETS) - 1 - k
    for dy, eng, color in ((0.22, TF, TODAY), (0, P, PROPOSED), (-0.22, W, BM25)):
        xs = data[style]['top3'][eng]
        ax.plot([q(xs, .25), q(xs, .75)], [y + dy] * 2, color=color, linewidth=4, solid_capstyle='round', alpha=0.9)
        ax.plot([q(xs, .5)], [y + dy], 'o', markersize=7.5, color=color, markeredgecolor=SURFACE, markeredgewidth=1.4)
    if style == WQ:
        for eng, dy in ((TF, 0.22), (P, 0)):
            m = q(data[style]['top3'][eng], .5)
            ax.annotate(f'{m / 1000:.1f}k', (q(data[style]['top3'][eng], .75), y + dy), xytext=(7, 0), textcoords='offset points', va='center', fontsize=9, color=INK, fontweight='bold')
ax.set_xscale('log'); ax.set_xlim(1500, 120000)
ax.set_xticks([2000, 5000, 10000, 20000, 50000, 100000]); ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _: f'{v / 1000:g}k'))
ax.set_yticks(range(len(SETS))); ax.set_yticklabels([s[1] for s in reversed(SETS)]); ax.set_ylim(-0.6, len(SETS) - 0.1)
ax.set_xlabel('body length of the pages in the top 3 (characters, log scale)')
handles = [plt.Line2D([], [], color=col_, linewidth=4, marker='o', markersize=7, label=l) for col_, l in ((TODAY, 'today'), (PROPOSED, 'proposed'), (BM25, 'Workspace BM25'))]
fig.legend(handles=handles, loc='lower center', ncol=3, frameon=False, fontsize=9, bbox_to_anchor=(0.6, 0.0))
titled(fig, 'Today, long queries return the longest pages', 'Pages in each query\'s top 3: dot = median, bar = middle half. Today\'s run on LibSQL, as shipped.')
fig.savefig(f'{out}/4-top3-page-length.png', dpi=170); plt.close(fig)
for f in ('1-gain-with-intervals.png', '2-per-question.png', '3-top3-page-length.png', '4-tie-orders.png'):
    if os.path.exists(f'{out}/{f}'): os.remove(f'{out}/{f}')
print('4 charts in', out)
