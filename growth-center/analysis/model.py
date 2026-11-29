"""Attendee-growth target model for CampusFest Bengaluru (next edition).

Every rate is anchored to a 2025 FACT from the RISA dataset (see engine tests)
or labelled ASSUMPTION. Run:  python analysis/model.py  -> prints tables and
writes data/plan.json (consumed by the Growth Center 'Plan' view & README).
"""
import json, os

# ---------------- 2025 facts (verified by tests/engine.test.mjs) ----------------
F = {
    "visitors": 2050, "registered_attendees": 1925, "walk_ins": 125, "spend": 274000, "budget": 300000,
    "regs": 2800, "confirmed": 2500, "confirmed_no_shows": 575, "day1": 1430, "day2": 1345,
    "ch": {  # regs, attendees, spend
        "College Partnerships": (450, 385, 31000), "Student Referrals": (350, 275, 19000),
        "Campus Ambassadors": (520, 390, 42000), "Organic Search": (250, 195, 14000),
        "Community Groups": (200, 165, 16000), "Paid Social": (680, 340, 93000), "Creator Partners": (350, 175, 59000),
    },
}
for k, (r, a, s) in F["ch"].items():
    F["ch"][k] = {"regs": r, "att": a, "spend": s, "show": a / r, "cpr": s / r, "cpa": s / a}

BUDGET = 300000  # ASSUMPTION: same approved cap as 2025 revised plan ("limited budget")

def scenario(name, p):
    rows = []
    def add(bet, audience, reach, reach_basis, regs, show, budget, basis):
        att = regs * show
        rows.append(dict(bet=bet, audience=audience, reach=round(reach), reach_basis=reach_basis, regs=round(regs),
                         show=show, attendees=round(att), budget=budget, basis=basis))
    ch = F["ch"]
    # 1. Club Squad Passes (College Partnerships scaled)
    members = p["colleges"] * p["clubs"] * p["members"]
    add("1 Club Squad Passes", "Club & society members at partner colleges", members,
        f'{p["colleges"]} colleges x {p["clubs"]} clubs x {p["members"]} members',
        members * p["squad_signup"], p["squad_show"], p["b_squad"],
        f'sign-up {p["squad_signup"]:.0%} (A); show {p["squad_show"]:.1%} vs 85.6% College Partnerships 2025 (F)')
    # 4. Ambassadors on pay-per-verified-attendee
    add("5 Ambassadors 2.0", "Peers of 50-80 campus ambassadors", p["ambassadors"] * p["amb_reach"],
        f'{p["ambassadors"]} ambassadors x {p["amb_reach"]} peers', p["ambassadors"] * p["amb_regs"], p["amb_show"], p["b_amb"],
        f'{p["amb_regs"]} regs/ambassador (A); show {p["amb_show"]:.0%} vs 75.0% 2025 (F)')
    # Maintained channels
    add("Base: Organic + listings", "Students searching fests (Google, Insider, knowafest)", p["org_regs"] / 0.10,
        "sessions at 10% session->reg (A)", p["org_regs"], ch["Organic Search"]["show"], p["b_org"],
        'show 78.0% (F); 2025 regs 250 (F)')
    add("Base: Community groups", "Student interest communities", p["com_regs"] / 0.08, "members at 8% conv (A)",
        p["com_regs"], ch["Community Groups"]["show"], p["b_com"], 'show 82.5% (F)')
    add("Base: Paid retargeting only", "Site visitors & brochure downloaders", p["paid_budget"] / 4, "retargeted users (A)",
        p["paid_budget"] / ch["Paid Social"]["cpr"], ch["Paid Social"]["show"] + 0.05, p["paid_budget"],
        f'cost/reg ₹{ch["Paid Social"]["cpr"]:.0f} (F), show 50%+5pp warmer audience (A)')
    add("Base: Creator barter (sponsor-funded)", "Creator followers", p["creator_regs"] / 0.02, "followers at 2% (A)",
        p["creator_regs"], ch["Creator Partners"]["show"], 0, 'show 50% (F); ₹0 cash - sponsor pays (A)')
    # 2. Check-in-triggered referrals: k-factor on all non-referral registrations
    non_ref = sum(r["regs"] for r in rows)
    add("2 Check-in referrals", "Friends of registrants", non_ref * 3, "3 invites per registrant (A)",
        non_ref * p["k"], p["ref_show"], p["b_ref"],
        f'k={p["k"]} vs 0.143 in 2025 (350/2,450) (F); show {p["ref_show"]:.0%} vs 78.6% (F)')
    regs = sum(r["regs"] for r in rows)
    registered_att = sum(r["attendees"] for r in rows)
    confirmed = regs * F["confirmed"] / F["regs"]  # 89.3% confirm share (F)
    # 3. No-show recovery engine: recovers a share of predicted confirmed no-shows
    predicted_no_shows = max(0, confirmed - registered_att)
    recovered = predicted_no_shows * p["recover"]
    rows.append(dict(bet="4 No-show recovery engine", audience="Confirmed registrants at risk of no-show",
                     reach=round(confirmed), reach_basis="all confirmed registrants",
                     regs=0, show=None, attendees=round(recovered), budget=p["b_noshow"],
                     basis=f'recovers {p["recover"]:.0%} of {round(predicted_no_shows)} predicted no-shows (A); 2025 lost 575 (F)'))
    # 5. Day-2 friend pass + walk-in capture
    day1 = (registered_att + recovered) * F["day1"] / F["visitors"]
    d2 = day1 * p["d2_rate"]
    rows.append(dict(bet="3 Day-2 friend pass + walk-ins", audience="Friends of Day-1 attendees + footfall",
                     reach=round(day1), reach_basis="Day-1 attendees (70% of unique, F)", regs=0, show=None,
                     attendees=round(d2 + p["walkins"]), budget=p["b_d2"],
                     basis=f'{p["d2_rate"]:.0%} of Day-1 bring a new friend (A) + {p["walkins"]} walk-ins (2025: 125, F)'))
    total_att = sum(r["attendees"] for r in rows)
    spend = sum(r["budget"] for r in rows)
    peak_day = total_att * F["day1"] / F["visitors"]
    return dict(name=name, rows=rows, registrations=round(regs), confirmed=round(confirmed), attendees=round(total_att),
                spend=spend, reserve=BUDGET - spend, cpa=spend / total_att, peak_day=round(peak_day),
                reach=sum(r["reach"] for r in rows[:7]))

# Base: deploy ₹2.65L, hold ₹35k (~12%) contingency released only when a bet clears its SCALE threshold.
BASE = dict(colleges=50, clubs=3, members=30, squad_signup=0.25, squad_show=0.86, b_squad=70000,
            ambassadors=60, amb_reach=150, amb_regs=12, amb_show=0.78, b_amb=50000,
            org_regs=350, b_org=20000, com_regs=250, b_com=15000, paid_budget=35000, creator_regs=100,
            k=0.22, ref_show=0.80, b_ref=35000, recover=0.30, b_noshow=25000, d2_rate=0.10, walkins=150, b_d2=15000)
# Stretch: same ₹3L cap — contingency released into the bets that clear thresholds; paid retargeting trimmed.
STRETCH = dict(BASE, colleges=60, clubs=4, squad_signup=0.25, squad_show=0.88, b_squad=85000,
               ambassadors=80, amb_regs=13, amb_show=0.80, b_amb=60000, org_regs=450, com_regs=300,
               paid_budget=20000, k=0.28, ref_show=0.82, b_ref=50000, recover=0.45, b_noshow=30000,
               d2_rate=0.15, walkins=250, b_d2=20000)

def main():
    out = {"facts_2025": {k: v for k, v in F.items() if k != "ch"},
           "channels_2025": F["ch"], "budget": BUDGET,
           "base": scenario("Base", BASE), "stretch": scenario("Stretch", STRETCH),
           "capacity_assumption_per_day": 4000}
    for s in ("base", "stretch"):
        sc = out[s]
        print(f'\n=== {sc["name"]}: {sc["attendees"]} verified visitors | regs {sc["registrations"]} | spend ₹{sc["spend"]:,} '
              f'(reserve ₹{sc["reserve"]:,}) | CPA ₹{sc["cpa"]:.0f} | peak day {sc["peak_day"]} | reach {sc["reach"]:,}')
        for r in sc["rows"]:
            sh = f'{r["show"]:.1%}' if r["show"] else '  -  '
            print(f'  {r["bet"]:<38} reach {r["reach"]:>6} regs {r["regs"]:>5} show {sh:>6} att {r["attendees"]:>5} ₹{r["budget"]:>6,}  | {r["basis"]}')
    # incremental contribution of each bet vs 2025 equivalent
    eq = {"1 Club Squad Passes": 385, "5 Ambassadors 2.0": 390, "2 Check-in referrals": 275,
          "4 No-show recovery engine": 0, "3 Day-2 friend pass + walk-ins": 125}
    for s in ("base", "stretch"):
        inc = {r["bet"]: r["attendees"] - eq[r["bet"]] for r in out[s]["rows"] if r["bet"] in eq}
        out[s]["incremental_vs_2025"] = inc
        print(s, 'incremental vs 2025:', inc, 'growth x', round(out[s]["attendees"] / F["visitors"], 2))
    # Prioritisation: score = base incremental attendees x confidence / effort (person-weeks)  (RICE-style)
    meta = {  # confidence reflects how much 2025 evidence backs the mechanic; effort = team person-weeks
        "1 Club Squad Passes": (0.8, 6, "College Partnerships: 85.6% show, ₹81/attendee in 2025"),
        "2 Check-in referrals": (0.8, 3, "Referrals: ₹69/attendee (best), 78.6% show in 2025"),
        "3 Day-2 friend pass + walk-ins": (0.4, 2, "Only walk-in counts (125) exist; +1 behaviour unobserved"),
        "4 No-show recovery engine": (0.7, 2, "575 confirmed no-shows; email showed 0 lift - new channel untested"),
        "5 Ambassadors 2.0": (0.7, 4, "Ambassadors: 75% show, ₹108/attendee in 2025"),
    }
    scores = []
    for bet, inc in out["base"]["incremental_vs_2025"].items():
        conf, effort, ev = meta[bet]
        budget = next(r["budget"] for r in out["base"]["rows"] if r["bet"] == bet)
        scores.append(dict(bet=bet, incremental_base=inc, incremental_stretch=out["stretch"]["incremental_vs_2025"][bet],
                           confidence=conf, effort_pw=effort, budget=budget, score=round(inc * conf / effort, 1),
                           cost_per_incremental=round(budget / inc) if inc > 0 else None, evidence=ev))
    out["priorities"] = sorted(scores, key=lambda x: -x["score"])
    for x in out["priorities"]:
        print(f'  {x["bet"]:<34} +{x["incremental_base"]:>4} (stretch +{x["incremental_stretch"]:>4}) conf {x["confidence"]} effort {x["effort_pw"]}pw ₹{x["budget"]:,} -> score {x["score"]}  ₹{x["cost_per_incremental"]}/incr')
    path = os.path.join(os.path.dirname(__file__), '..', 'data', 'plan.json')
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, indent=1, ensure_ascii=False)

if __name__ == '__main__':
    main()
