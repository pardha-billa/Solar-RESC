import { useState, useMemo, useEffect } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend, Cell, LineChart, Line, CartesianGrid } from "recharts";
import { DEFAULT_CFG, DEFAULT_SLABS, type Cfg, type Slab } from "./defaults";
import { fetchSolarDefaults, refreshSolarDefaults } from "./firebase-config";

const SLOGANS = [
  "Save up to 90% on monthly electricity bills",
  "Pay back in 4–5 years, then 20+ years of free power",
  "Lock in your rate — hedge against rising grid tariffs",
  "Claim 40% accelerated depreciation (businesses)",
  "Net-metering: export excess solar back to the grid",
  "25-year panel warranty · 8-year inverter warranty",
  "Reduce your business carbon footprint",
  "Increase property value with a green-certified roof",
];

type CostRow = { key: keyof Cfg; label: string; unit: string; type: "wp" | "perkw" | "fixed"; icon: string };
type Plan = { pct: number; label: string; sub: string; color: string; light: string; text: string };
type PlanCalc = Plan & { down: number; financed: number; emi: number; totalPaid: number; outflow: number; saving: number; payback: number };

const COST_ROWS: CostRow[] = [
  { key:"panelPerWp",       label:"Solar Panels",   unit:"₹/Wp",    type:"wp",    icon:"🔆" },
  { key:"wiringPerKw",      label:"Wiring & Cable", unit:"₹/kW",    type:"perkw", icon:"🔌" },
  { key:"acdbFixed",        label:"AC/DB Box",      unit:"₹ fixed", type:"fixed", icon:"🗃️" },
  { key:"accessoriesPerKw", label:"Accessories",    unit:"₹/kW",    type:"perkw", icon:"🔧" },
  { key:"transportFixed",   label:"Transport",      unit:"₹ fixed", type:"fixed", icon:"🚛" },
  { key:"installPerKw",     label:"Installation",   unit:"₹/kW",    type:"perkw", icon:"👷" },
];

const PLANS: Plan[] = [
  { pct:30,  label:"30% Down",     sub:"Customer-Friendly", color:"#f59e0b", light:"#fef9c3", text:"#92400e" },
  { pct:50,  label:"50% Down",     sub:"Balanced Plan",     color:"#10b981", light:"#ecfdf5", text:"#065f46" },
  { pct:100, label:"Full Payment", sub:"Best Savings",      color:"#3b82f6", light:"#eff6ff", text:"#1e40af" },
];

const fmt  = (n: number) => n >= 100000 ? "₹"+(n/100000).toFixed(2)+"L" : n >= 1000 ? "₹"+(n/1000).toFixed(1)+"k" : "₹"+Math.round(n);
const fmtR = (n: number) => "₹"+Math.round(n).toLocaleString("en-IN");
const fmtL = (n: number) => "₹"+(n/100000).toFixed(1)+"L";

function calcEMI(p: number, annR: number, n: number): number {
  if (!p || p <= 0) return 0;
  if (annR === 0) return p / n;
  const r = annR / 100 / 12;
  return (p * r * Math.pow(1+r,n)) / (Math.pow(1+r,n)-1);
}

// Outstanding principal after k EMI payments on a loan of P at annR% p.a. for n months
function outstandingBalance(P: number, annR: number, n: number, k: number): number {
  if (P <= 0 || k >= n) return 0;
  if (k <= 0) return P;
  if (annR === 0) return P * (1 - k/n);
  const r = annR / 100 / 12;
  const emi = calcEMI(P, annR, n);
  return Math.max(0, P * Math.pow(1+r, k) - emi * (Math.pow(1+r, k) - 1) / r);
}

// Months required to pay off principal P at given EMI at annR% p.a.
function monthsToPayoff(P: number, emi: number, annR: number): number {
  if (P <= 0) return 0;
  if (emi <= 0) return Infinity;
  if (annR === 0) return Math.ceil(P / emi);
  const r = annR / 100 / 12;
  if (emi <= P * r) return Infinity; // EMI too small to cover even interest
  return Math.ceil(-Math.log(1 - P * r / emi) / Math.log(1 + r));
}
function rowCost(row: CostRow, cfg: Cfg, kw: number): number {
  if (row.type==="wp")    return cfg[row.key] * kw * 1000;
  if (row.type==="perkw") return cfg[row.key] * kw;
  return cfg[row.key];
}
function resolveInverter(slabs: Slab[], kw: number): Slab | null {
  const sorted = [...slabs].sort((a,b) => a.upToKw - b.upToKw);
  return sorted.find(s => s.upToKw >= kw) || sorted[sorted.length - 1] || null;
}
let nextId = 100;

const ADMIN = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("admin");

const InfoCard = ({ label, val, color="#1f2937", sub }: { label: string; val: string; color?: string; sub?: string }) => (
  <div style={{ background:"rgba(255,255,255,0.75)", borderRadius:10, padding:"12px 14px" }}>
    <div style={{ fontSize:17, fontWeight:800, color }}>{val}</div>
    <div style={{ fontSize:11, color:"#6b7280", marginTop:2 }}>{label}</div>
    {sub && <div style={{ fontSize:10, color:"#9ca3af" }}>{sub}</div>}
  </div>
);

export default function App() {
  const [units, setUnits]             = useState(1200);
  const [unitsInput, setUnitsInput]   = useState("1200");
  const [tariffInput, setTariffInput] = useState(String(DEFAULT_CFG.tariff));
  const [showAdmin, setShowAdmin]     = useState(false);
  const [unlocked, setUnlocked]       = useState(false);
  const [pass, setPass]               = useState("");
  const [passErr, setPassErr]         = useState(false);
  const [cfg, setCfg]                 = useState<Cfg>(DEFAULT_CFG);
  const [slabs, setSlabs]             = useState<Slab[]>(DEFAULT_SLABS);
  const [editSlab, setEditSlab]       = useState<Slab | null>(null);
  const [newSlab, setNewSlab]         = useState<{ upToKw: string; price: string }>({ upToKw:"", price:"" });
  const [syncSource, setSyncSource]   = useState<"remote" | "cached" | "baked" | "loading">("loading");
  const [exportToast, setExportToast] = useState("");
  const [refreshing, setRefreshing]   = useState(false);
  const [refreshMsg, setRefreshMsg]   = useState("");
  const [sloganIdx, setSloganIdx]     = useState(0);
  const [page, setPage]               = useState(0);
  const [discount, setDiscount]       = useState(0); // % off on Full Payment (sales-applied, max 10%)
  const [calcPlan, setCalcPlan]       = useState(0); // 0 = 30% Down, 1 = 50% Down
  const [calcMonthsPaid, setCalcMonthsPaid] = useState(12);
  const [calcExtra, setCalcExtra]     = useState(0);
  const [businessWhatsapp, setBusinessWhatsapp] = useState("");
  const [leadName, setLeadName]       = useState("");
  const [leadPhone, setLeadPhone]     = useState("");
  const [leadNotes, setLeadNotes]     = useState("");
  const [leadErr, setLeadErr]         = useState("");

  useEffect(() => {
    const t = setInterval(() => setSloganIdx(i => (i + 1) % SLOGANS.length), 5000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (ADMIN && showAdmin) return;
    const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-section]"));
    if (!sections.length) return;
    const observer = new IntersectionObserver(
      entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            const id = (entry.target as HTMLElement).dataset.section;
            if (id) {
              const idx = PAGES.findIndex(p => p.id === id);
              if (idx >= 0) setPage(idx);
            }
          }
        });
      },
      { rootMargin: "-25% 0px -65% 0px" }
    );
    sections.forEach(s => observer.observe(s));
    return () => observer.disconnect();
  }, [showAdmin]);

  const goToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const submitLead = () => {
    const name = leadName.trim();
    const phone = leadPhone.trim();
    if (!name) { setLeadErr("Please enter customer name"); return; }
    if (!phone || phone.replace(/\D/g,"").length < 10) { setLeadErr("Please enter a valid 10-digit phone"); return; }
    if (!businessWhatsapp) { setLeadErr("Business WhatsApp not configured. Ask admin to set it in Firebase."); return; }
    setLeadErr("");

    const lines = [
      "🌞 *GV Solar — Quote Request*",
      "",
      `👤 *Customer:* ${name}`,
      `📞 *Phone:* ${phone}`,
      "",
      "📊 *Requirements*",
      `• Monthly consumption: ${units} units`,
      `• Tariff: ₹${cfg.tariff}/unit`,
      `• Current monthly bill: ${fmt(d.oldBill)}`,
      "",
      "⚡ *Recommended System*",
      `• Size: ${d.sysKw} kW`,
      `• Coverage: ${d.coverage}%`,
      `• Monthly generation: ~${d.monthlyGen} units`,
      `• Investment: ${fmtR(d.sellPrice)}`,
      "",
      "💡 *Estimated Savings*",
      `• Monthly solar savings: ${fmt(d.solarSav)}`,
      `• 25-year savings: ${fmt(d.solarSav * 300)}`,
    ];
    if (leadNotes.trim()) {
      lines.push("", `📝 *Notes:* ${leadNotes.trim()}`);
    }
    const msg = lines.join("\n");
    const url = `https://wa.me/${businessWhatsapp.replace(/[^\d]/g, "")}?text=${encodeURIComponent(msg)}`;
    window.open(url, "_blank");
  };

  const PAGES = [
    { id: "quote", label: "Quote",  icon: "📋" },
    { id: "plans", label: "Plans",  icon: "💳" },
    { id: "roi",   label: "ROI",    icon: "📈" },
    { id: "calc",  label: "Calc",   icon: "🧮" },
  ];

  useEffect(() => {
    (async () => {
      const { data, source } = await fetchSolarDefaults();
      setCfg(data.cfg);
      setSlabs(data.slabs);
      setTariffInput(String(data.cfg.tariff));
      setBusinessWhatsapp(data.businessWhatsapp || "");
      if (data.slabs.length) nextId = Math.max(...data.slabs.map(s => s.id), 100) + 1;
      setSyncSource(source);
    })();
  }, []);

  const doRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshMsg("");
    try {
      const { data, source, updated } = await refreshSolarDefaults();
      setCfg(data.cfg);
      setSlabs(data.slabs);
      setTariffInput(String(data.cfg.tariff));
      setBusinessWhatsapp(data.businessWhatsapp || "");
      if (data.slabs.length) nextId = Math.max(...data.slabs.map(s => s.id), 100) + 1;
      setSyncSource(source);
      setRefreshMsg(updated ? "✓ Updated to latest" : "✓ Already up to date");
    } catch {
      setRefreshMsg("✕ Refresh failed — check internet");
    } finally {
      setRefreshing(false);
      setTimeout(() => setRefreshMsg(""), 3000);
    }
  };

  const setC = (k: keyof Cfg, v: string) => setCfg(c => ({ ...c, [k]: parseFloat(v)||0 }));
  const applyUnits = (raw: string) => { const v = Math.max(200, Math.min(6000, parseInt(raw)||200)); setUnits(v); setUnitsInput(String(v)); };
  const applyTariff = (raw: string) => {
    const v = Math.max(1, Math.min(50, parseFloat(raw)||DEFAULT_CFG.tariff));
    setCfg(c => ({ ...c, tariff: v }));
    setTariffInput(String(v));
  };

  const addSlab = () => {
    const kw = parseFloat(newSlab.upToKw); const pr = parseFloat(newSlab.price);
    if (!kw || !pr) return;
    setSlabs(s => [...s, { id: nextId++, upToKw: kw, price: pr }]);
    setNewSlab({ upToKw:"", price:"" });
  };
  const saveSlab = () => {
    if (!editSlab) return;
    setSlabs(s => s.map(x => x.id===editSlab.id ? { ...editSlab } : x));
    setEditSlab(null);
  };
  const delSlab = (id: number) => setSlabs(s => s.filter(x => x.id !== id));

  const exportDefaults = async () => {
    const json = JSON.stringify({ cfg, slabs, businessWhatsapp }, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setExportToast("✓ Copied — paste into Firebase Console → Remote Config → solar_defaults → Publish");
    } catch {
      setExportToast("Copy failed — see browser console");
      console.log(json);
    }
    setTimeout(() => setExportToast(""), 6000);
  };

  const sortedSlabs = useMemo(() => [...slabs].sort((a,b) => a.upToKw - b.upToKw), [slabs]);

  const d = useMemo(() => {
    const rawKw    = (units * 0.8) / cfg.genPerKw;
    const sysKw    = Math.max(1, Math.round(rawKw));
    const coverage = Math.round((sysKw * cfg.genPerKw / units) * 100);

    const matchedSlab = resolveInverter(slabs, sysKw);
    const inverterCost = matchedSlab ? matchedSlab.price : 0;

    const breakdown = COST_ROWS.map(r => ({ key:r.key, label:r.label, icon:r.icon, unit:r.unit, total: rowCost(r, cfg, sysKw) }));
    const nonInvCost = breakdown.reduce((s,r) => s+r.total, 0);
    const actualCost = nonInvCost + inverterCost;
    const sellPrice  = cfg.sellPerKw * sysKw;
    const grossProfit = sellPrice - actualCost;

    const monthlyGen = sysKw * cfg.genPerKw;
    const oldBill    = units * cfg.tariff;
    const solarSav   = Math.min(monthlyGen, units) * cfg.tariff;
    const newGrid    = Math.max(0, oldBill - solarSav);
    const annualSav  = solarSav * 12;

    const discountedFull = sellPrice * (1 - discount/100);

    const plans: PlanCalc[] = PLANS.map(p => {
      const planPrice = p.pct === 100 ? discountedFull : sellPrice;
      const down      = planPrice * p.pct / 100;
      const financed  = planPrice - down;
      const emi       = p.pct===100 ? 0 : calcEMI(financed, cfg.interest, cfg.tenure);
      const outflow   = emi + newGrid;
      const saving    = oldBill - outflow;
      const payback   = Math.ceil(planPrice / solarSav);
      return { ...p, down, financed, emi, totalPaid: down + emi*cfg.tenure, outflow, saving, payback };
    });

    return { sysKw, coverage, actualCost, inverterCost, matchedSlab, breakdown, sellPrice, discountedFull, grossProfit, monthlyGen, oldBill, solarSav, newGrid, annualSav, plans };
  }, [units, cfg, slabs, discount]);

  const chartData = [
    { name:"No Solar", grid:Math.round(d.oldBill), emi:0 },
    ...d.plans.map(p => ({ name:p.label.replace(" Down",""), grid:Math.round(d.newGrid), emi:Math.round(p.emi) })),
  ];

  // 25-year cumulative cost projection — when do each plan + no-solar baseline cross?
  const projection = useMemo(() => {
    const YEARS = 25;
    const tenureYears = cfg.tenure / 12;
    return Array.from({ length: YEARS + 1 }, (_, year) => {
      const emiYears = Math.min(year, tenureYears);
      const noSolar = d.oldBill * 12 * year;
      const p30 = d.plans[0];
      const p50 = d.plans[1];
      const full = d.discountedFull + d.newGrid * 12 * year;
      const p30c = p30.down + p30.emi * 12 * emiYears + d.newGrid * 12 * year;
      const p50c = p50.down + p50.emi * 12 * emiYears + d.newGrid * 12 * year;
      return { year, noSolar, p30: Math.round(p30c), p50: Math.round(p50c), full: Math.round(full) };
    });
  }, [d, cfg.tenure]);

  // Yearly net savings per plan vs no-solar baseline (year 25 = headline number)
  const yearlySavings = useMemo(() => {
    const last = projection[projection.length - 1];
    return {
      p30: last.noSolar - last.p30,
      p50: last.noSolar - last.p50,
      full: last.noSolar - last.full,
    };
  }, [projection]);

  const pageContent = (id: string) => {
    if (id === "quote") return (
      <>
        <div style={{ background:"white", borderRadius:12, padding:18, marginBottom:14, boxShadow:"0 1px 6px rgba(0,0,0,0.07)" }}>
          <div style={{ fontSize:15, fontWeight:700, color:"#1e3a5f", marginBottom:12 }}>📊 Customer Inputs</div>
          <div style={{ fontSize:12, color:"#6b7280", marginBottom:6, fontWeight:600 }}>Monthly Electricity Consumption</div>
          <div style={{ display:"flex", alignItems:"center", gap:14, marginBottom:10 }}>
            <input type="range" min={200} max={6000} step={50} value={units}
              onChange={e => { const v=+e.target.value; setUnits(v); setUnitsInput(String(v)); }}
              style={{ flex:1, accentColor:"#1a5c3a" }} />
            <div style={{ display:"flex", alignItems:"center", gap:6, flexShrink:0 }}>
              <input type="number" value={unitsInput}
                onChange={e => setUnitsInput(e.target.value)}
                onBlur={() => applyUnits(unitsInput)}
                onKeyDown={e => { if(e.key==="Enter"){ applyUnits(unitsInput); (e.target as HTMLInputElement).blur(); }}}
                style={{ width:84, padding:"7px 8px", borderRadius:8, border:"2px solid #1a5c3a", fontWeight:800, fontSize:16, textAlign:"center" }} />
              <span style={{ color:"#6b7280", fontSize:12 }}>units</span>
            </div>
          </div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginBottom:14 }}>
            {[500,1000,1500,2000,3000,4500].map(v => (
              <button key={v} onClick={() => { setUnits(v); setUnitsInput(String(v)); }}
                style={{ padding:"4px 12px", borderRadius:20, border:`1.5px solid ${units===v?"#1a5c3a":"#e5e7eb"}`, background:units===v?"#1a5c3a":"white", color:units===v?"white":"#6b7280", cursor:"pointer", fontSize:12, fontWeight:units===v?700:400 }}>
                {v}
              </button>
            ))}
          </div>
          <div style={{ fontSize:12, color:"#6b7280", marginBottom:6, fontWeight:600 }}>Customer's Tariff</div>
          <div style={{ display:"flex", alignItems:"center", gap:10 }}>
            <span style={{ color:"#6b7280", fontSize:14 }}>₹</span>
            <input type="number" step={0.1} value={tariffInput}
              onChange={e => setTariffInput(e.target.value)}
              onBlur={() => applyTariff(tariffInput)}
              onKeyDown={e => { if(e.key==="Enter"){ applyTariff(tariffInput); (e.target as HTMLInputElement).blur(); }}}
              style={{ width:84, padding:"7px 8px", borderRadius:8, border:"2px solid #1a5c3a", fontWeight:800, fontSize:16, textAlign:"center" }} />
            <span style={{ color:"#6b7280", fontSize:12 }}>/unit</span>
            <button onClick={() => applyTariff(String(DEFAULT_CFG.tariff))}
              style={{ marginLeft:"auto", background:"#f3f4f6", color:"#6b7280", border:"1px solid #e5e7eb", borderRadius:6, padding:"4px 8px", cursor:"pointer", fontSize:10 }}>
              Default ₹{DEFAULT_CFG.tariff}
            </button>
          </div>
          <div style={{ marginTop:10, fontSize:12, color:"#9ca3af" }}>
            Monthly bill: <strong style={{ color:"#1f2937" }}>{fmt(d.oldBill)}</strong>
          </div>
        </div>

        <div onClick={() => setSloganIdx(i => (i + 1) % SLOGANS.length)}
          style={{ background:"linear-gradient(135deg,#fff7ed,#fed7aa)", borderRadius:12, padding:"12px 14px", marginBottom:14, border:"1px solid #fdba74", display:"flex", alignItems:"center", gap:12, cursor:"pointer" }}>
          <div style={{ fontSize:22, lineHeight:1 }}>💡</div>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:9, color:"#9a3412", fontWeight:700, textTransform:"uppercase", letterSpacing:.5 }}>Sales Tip · {sloganIdx+1}/{SLOGANS.length}</div>
            <div key={sloganIdx} style={{ fontSize:13, fontWeight:700, color:"#7c2d12", marginTop:2, lineHeight:1.35, animation:"slogan-fade 0.4s ease" }}>{SLOGANS[sloganIdx]}</div>
          </div>
        </div>

        <div style={{ background:"linear-gradient(135deg,#ecfdf5,#d1fae5)", borderRadius:12, padding:16, marginBottom:14, border:"1px solid #6ee7b7" }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:12, flexWrap:"wrap" }}>
            <div style={{ fontSize:14, fontWeight:700, color:"#065f46" }}>⚡ Recommended System</div>
            <span style={{ background:"#bbf7d0", color:"#065f46", borderRadius:20, padding:"2px 8px", fontSize:11, fontWeight:700 }}>{d.coverage}% Coverage</span>
            {ADMIN && d.matchedSlab && <span style={{ background:"#dbeafe", color:"#1e40af", borderRadius:20, padding:"2px 8px", fontSize:11, fontWeight:600 }}>≤{d.matchedSlab.upToKw}kW · {fmtR(d.inverterCost)}</span>}
          </div>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(2,1fr)", gap:8, marginBottom:8 }}>
            {(ADMIN
              ? ([["System Size",`${d.sysKw} kW`,"#065f46"],["Generation",`~${d.monthlyGen} units/mo`,"#065f46"],["Actual Cost",fmtR(d.actualCost),"#065f46"],["Selling Price",fmtR(d.sellPrice),"#1d4ed8"]] as [string, string, string][])
              : ([["System Size",`${d.sysKw} kW`,"#065f46"],["Generation",`~${d.monthlyGen} units/mo`,"#065f46"],["Investment",fmtR(d.sellPrice),"#1d4ed8"]] as [string, string, string][])
            ).map(([l,v,c]) => (
              <InfoCard key={l} label={l} val={v} color={c} />
            ))}
          </div>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:8 }}>
            {([["Old Bill",fmt(d.oldBill),"#dc2626"],["Solar Saving",fmt(d.solarSav),"#059669"],["Grid Bill",fmt(d.newGrid),"#d97706"]] as [string, string, string][]).map(([l,v,c]) => (
              <InfoCard key={l} label={l} val={v} color={c} />
            ))}
          </div>
        </div>

        {/* Lead capture — submit to business WhatsApp */}
        <div style={{ background:"linear-gradient(135deg,#dcfce7,#bbf7d0)", borderRadius:12, padding:16, marginBottom:14, border:"1px solid #4ade80", boxShadow:"0 2px 8px rgba(34,197,94,0.15)" }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
            <span style={{ fontSize:18 }}>📲</span>
            <div style={{ fontSize:14, fontWeight:700, color:"#065f46" }}>Get In Touch</div>
          </div>
          <div style={{ fontSize:11, color:"#15803d", marginBottom:12, lineHeight:1.4 }}>Send this quote to GV Energy Solutions on WhatsApp. We'll follow up to schedule a site survey.</div>

          <div style={{ display:"grid", gridTemplateColumns:"1fr", gap:8, marginBottom:10 }}>
            <input type="text" placeholder="Customer name *" value={leadName}
              onChange={e => { setLeadName(e.target.value); setLeadErr(""); }}
              style={{ padding:"9px 12px", borderRadius:8, border:"1.5px solid #86efac", fontSize:14, background:"white", boxSizing:"border-box" }} />
            <input type="tel" placeholder="Phone number * (10 digits)" value={leadPhone}
              onChange={e => { setLeadPhone(e.target.value); setLeadErr(""); }}
              style={{ padding:"9px 12px", borderRadius:8, border:"1.5px solid #86efac", fontSize:14, background:"white", boxSizing:"border-box" }} />
            <textarea placeholder="Notes (optional) — best time to call, address, etc." value={leadNotes}
              onChange={e => setLeadNotes(e.target.value)}
              rows={2}
              style={{ padding:"9px 12px", borderRadius:8, border:"1.5px solid #86efac", fontSize:13, background:"white", boxSizing:"border-box", fontFamily:"inherit", resize:"vertical" }} />
          </div>

          {leadErr && <div style={{ color:"#dc2626", fontSize:11, marginBottom:8 }}>{leadErr}</div>}

          <button onClick={submitLead}
            disabled={!leadName.trim() || !leadPhone.trim()}
            style={{ width:"100%", background: !leadName.trim() || !leadPhone.trim() ? "#9ca3af" : "#25D366", color:"white", border:"none", borderRadius:10, padding:"12px 16px", fontSize:14, fontWeight:700, cursor: !leadName.trim() || !leadPhone.trim() ? "not-allowed" : "pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:8, boxShadow:"0 2px 8px rgba(37,211,102,0.3)" }}>
            <span style={{ fontSize:18 }}>📲</span> Send Quote on WhatsApp
          </button>

          {!businessWhatsapp && (
            <div style={{ marginTop:8, fontSize:10, color:"#92400e", textAlign:"center", fontStyle:"italic" }}>
              ⚠ Admin: set <code>businessWhatsapp</code> in Firebase (e.g. "+919876543210") to enable this.
            </div>
          )}
        </div>
      </>
    );

    if (id === "plans") return (
      <div style={{ display:"grid", gridTemplateColumns:"1fr", gap:12 }}>
        {d.plans.map(p => (
          <div key={p.pct} style={{ background:"white", borderRadius:14, overflow:"hidden", boxShadow:"0 2px 12px rgba(0,0,0,0.08)" }}>
            <div style={{ background:p.color, padding:"12px 14px", color:"white" }}>
              <div style={{ fontWeight:800, fontSize:15 }}>{p.label}</div>
              <div style={{ fontSize:10, opacity:.85 }}>{p.sub}</div>
            </div>
            <div style={{ padding:14 }}>
              <div style={{ marginBottom:10 }}>
                <div style={{ fontSize:10, color:"#9ca3af" }}>Upfront Payment</div>
                <div style={{ fontSize:20, fontWeight:800, color:p.color }}>{fmt(p.down)}</div>
              </div>
              {p.pct < 100 ? (<>
                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:6, marginBottom:8 }}>
                  <div style={{ background:"#f9fafb", borderRadius:8, padding:"7px 9px" }}>
                    <div style={{ fontSize:13, fontWeight:700 }}>{fmt(p.emi)}</div>
                    <div style={{ fontSize:9, color:"#9ca3af" }}>Monthly EMI</div>
                  </div>
                  <div style={{ background:"#f9fafb", borderRadius:8, padding:"7px 9px" }}>
                    <div style={{ fontSize:13, fontWeight:700 }}>{fmt(p.financed)}</div>
                    <div style={{ fontSize:9, color:"#9ca3af" }}>Financed</div>
                  </div>
                </div>
                <div style={{ background:p.light, borderRadius:8, padding:"8px 10px", marginBottom:6 }}>
                  <div style={{ fontSize:10, color:p.text, fontWeight:600 }}>Total Monthly Outflow</div>
                  <div style={{ fontSize:17, fontWeight:800, color:p.text }}>{fmt(p.outflow)}</div>
                  <div style={{ fontSize:9, color:p.text, opacity:.75 }}>EMI {fmt(p.emi)} + Grid {fmt(d.newGrid)}</div>
                </div>
                <div style={{ background:p.saving>0?"#f0fdf4":"#fff1f2", borderRadius:8, padding:"8px 10px", marginBottom:6 }}>
                  <div style={{ fontSize:10, fontWeight:600, color:p.saving>0?"#15803d":"#dc2626" }}>
                    {p.saving>0?"💚 Saves vs Old Bill":"⚠️ Extra vs Old Bill"}
                  </div>
                  <div style={{ fontSize:17, fontWeight:800, color:p.saving>0?"#16a34a":"#dc2626" }}>{fmt(Math.abs(p.saving))}/mo</div>
                </div>
                <div style={{ display:"flex", justifyContent:"space-between", fontSize:11, color:"#6b7280", paddingTop:6, borderTop:"1px solid #f3f4f6" }}>
                  <span>Total Paid ({cfg.tenure} mo)</span>
                  <span style={{ fontWeight:700, color:"#1f2937" }}>{fmt(p.totalPaid)}</span>
                </div>
              </>) : (<>
                {/* Discount control — sales applies up to 10% off for full payment */}
                <div style={{ background:"linear-gradient(135deg,#f0fdf4,#dcfce7)", borderRadius:8, padding:"10px 12px", marginBottom:8, border:"1px solid #86efac" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                    <span style={{ fontSize:11, color:"#065f46", fontWeight:700 }}>🎯 Sales Discount</span>
                    <span style={{ fontSize:15, fontWeight:800, color:"#15803d" }}>{discount.toFixed(1)}%</span>
                  </div>
                  <input type="range" min={0} max={10} step={0.5} value={discount}
                    onChange={e => setDiscount(+e.target.value)}
                    style={{ width:"100%", accentColor:"#15803d", marginBottom:4 }} />
                  <div style={{ display:"flex", justifyContent:"space-between", fontSize:10, color:"#065f46" }}>
                    <span>0%</span><span>5%</span><span>10% max</span>
                  </div>
                  {discount > 0 && (
                    <div style={{ marginTop:8, paddingTop:8, borderTop:"1px dashed #86efac", display:"flex", justifyContent:"space-between", fontSize:11 }}>
                      <span style={{ color:"#065f46" }}>You save</span>
                      <span style={{ fontWeight:800, color:"#15803d" }}>{fmtR(d.sellPrice - d.discountedFull)}</span>
                    </div>
                  )}
                  {discount > 0 && (
                    <div style={{ display:"flex", justifyContent:"space-between", fontSize:11, marginTop:3 }}>
                      <span style={{ color:"#6b7280", textDecoration:"line-through" }}>{fmtR(d.sellPrice)}</span>
                      <span style={{ fontWeight:800, color:"#15803d" }}>→ {fmtR(d.discountedFull)}</span>
                    </div>
                  )}
                </div>
                <div style={{ background:"#f0fdf4", borderRadius:8, padding:"8px 10px", marginBottom:6 }}>
                  <div style={{ fontSize:10, fontWeight:600, color:"#15803d" }}>💚 Monthly Savings</div>
                  <div style={{ fontSize:17, fontWeight:800, color:"#16a34a" }}>{fmt(d.solarSav)}/mo</div>
                </div>
                <div style={{ background:"#eff6ff", borderRadius:8, padding:"8px 10px", marginBottom:6 }}>
                  <div style={{ fontSize:10, fontWeight:600, color:"#1e40af" }}>⏱ Payback Period</div>
                  <div style={{ fontSize:17, fontWeight:800, color:"#2563eb" }}>~{p.payback} months</div>
                </div>
                <div style={{ background:"#fef9c3", borderRadius:8, padding:"8px 10px" }}>
                  <div style={{ fontSize:10, fontWeight:600, color:"#a16207" }}>25-yr Savings</div>
                  <div style={{ fontSize:13, fontWeight:800, color:"#92400e" }}>{fmt(d.solarSav*300)}</div>
                </div>
              </>)}
            </div>
          </div>
        ))}
      </div>
    );

    if (id === "calc") {
      const plan = d.plans[calcPlan];
      const r = cfg.interest / 100 / 12;
      const monthsClamped = Math.max(1, Math.min(calcMonthsPaid, cfg.tenure - 1));
      const outstanding = outstandingBalance(plan.financed, cfg.interest, cfg.tenure, monthsClamped);
      const paidSoFar = plan.down + plan.emi * monthsClamped;
      const interestPaidSoFar = (plan.emi * monthsClamped) - (plan.financed - outstanding);
      const interestSavedByClosing = (cfg.tenure - monthsClamped) * plan.emi - outstanding;
      const remainingMonths = cfg.tenure - monthsClamped;

      const extra = Math.min(calcExtra, outstanding);
      const newPrincipal = Math.max(0, outstanding - extra);

      // Option 1: keep EMI same, shorter tenure
      const newTenureSameEmi = newPrincipal > 0 ? monthsToPayoff(newPrincipal, plan.emi, cfg.interest) : 0;
      const opt1TotalRemaining = extra + plan.emi * newTenureSameEmi;
      const interestSavedOpt1 = (plan.emi * remainingMonths) - opt1TotalRemaining;

      // Option 2: keep tenure same, reduce EMI
      const newEmi = newPrincipal > 0 && remainingMonths > 0 ? calcEMI(newPrincipal, cfg.interest, remainingMonths) : 0;
      const opt2TotalRemaining = extra + newEmi * remainingMonths;
      const interestSavedOpt2 = (plan.emi * remainingMonths) - opt2TotalRemaining;

      const maxExtra = Math.max(10000, Math.ceil(outstanding / 10000) * 10000);

      return (
        <>
          <div style={{ background:"linear-gradient(135deg,#eff6ff,#dbeafe)", borderRadius:12, padding:14, marginBottom:14, border:"1px solid #93c5fd" }}>
            <div style={{ fontSize:14, fontWeight:700, color:"#1e40af", marginBottom:4 }}>🧮 Loan Closure Tools</div>
            <div style={{ fontSize:11, color:"#1e3a5f", lineHeight:1.4 }}>Use this when customer asks <em>"what if I close the loan early?"</em> or <em>"what if I pay extra?"</em>. Picks remaining tenure, shows payoff & part-payment options.</div>
          </div>

          <div style={{ background:"white", borderRadius:12, padding:16, marginBottom:14, boxShadow:"0 1px 6px rgba(0,0,0,0.07)" }}>
            <div style={{ fontSize:11, color:"#6b7280", fontWeight:700, marginBottom:8, textTransform:"uppercase", letterSpacing:.4 }}>Which plan does customer have?</div>
            <div style={{ display:"flex", gap:8, marginBottom:14 }}>
              {[0,1].map(i => (
                <button key={i} onClick={() => setCalcPlan(i)}
                  style={{ flex:1, padding:"10px 12px", borderRadius:10, border:`1.5px solid ${calcPlan === i ? d.plans[i].color : "#e5e7eb"}`, background: calcPlan === i ? d.plans[i].color : "white", color: calcPlan === i ? "white" : "#6b7280", fontSize:13, fontWeight: calcPlan === i ? 700 : 500, cursor:"pointer" }}>
                  {d.plans[i].label}
                </button>
              ))}
            </div>

            <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, marginBottom:6 }}>
              <span style={{ fontWeight:600, color:"#374151" }}>Months paid so far</span>
              <span style={{ fontWeight:800, color:"#1e3a5f" }}>{monthsClamped} <span style={{ fontWeight:400, color:"#9ca3af" }}>/ {cfg.tenure}</span></span>
            </div>
            <input type="range" min={1} max={cfg.tenure - 1} value={monthsClamped}
              onChange={e => setCalcMonthsPaid(+e.target.value)}
              style={{ width:"100%", accentColor:"#1a5c3a" }} />
            <div style={{ display:"flex", justifyContent:"space-between", fontSize:10, color:"#9ca3af", marginTop:2 }}>
              <span>1 mo</span><span>{Math.floor(cfg.tenure / 2)} mo</span><span>{cfg.tenure - 1} mo</span>
            </div>

            <div style={{ marginTop:10, padding:"8px 10px", background:"#f9fafb", borderRadius:8, display:"flex", justifyContent:"space-between", fontSize:11, color:"#6b7280" }}>
              <span>Original EMI: <strong style={{ color:"#1f2937" }}>{fmt(plan.emi)}/mo</strong></span>
              <span>Financed: <strong style={{ color:"#1f2937" }}>{fmt(plan.financed)}</strong></span>
            </div>
          </div>

          {/* Foreclosure */}
          <div style={{ background:"linear-gradient(135deg,#fef3c7,#fde68a)", borderRadius:12, padding:14, marginBottom:14, border:"1px solid #fcd34d" }}>
            <div style={{ fontSize:14, fontWeight:700, color:"#78350f", marginBottom:10 }}>🏁 Close Loan Today</div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
              <div style={{ background:"white", borderRadius:10, padding:"10px 12px" }}>
                <div style={{ fontSize:10, color:"#92400e", fontWeight:600 }}>Pay to bank now</div>
                <div style={{ fontSize:19, fontWeight:800, color:"#92400e", marginTop:2 }}>{fmt(outstanding)}</div>
              </div>
              <div style={{ background:"white", borderRadius:10, padding:"10px 12px" }}>
                <div style={{ fontSize:10, color:"#15803d", fontWeight:600 }}>Interest you save</div>
                <div style={{ fontSize:19, fontWeight:800, color:"#15803d", marginTop:2 }}>{fmt(interestSavedByClosing)}</div>
              </div>
            </div>
            <div style={{ marginTop:10, paddingTop:10, borderTop:"1px dashed #fcd34d", display:"flex", justifyContent:"space-between", fontSize:11, color:"#78350f" }}>
              <span>Paid till now: <strong>{fmt(paidSoFar)}</strong></span>
              <span>Of which interest: <strong>{fmt(interestPaidSoFar)}</strong></span>
            </div>
          </div>

          {/* Part payment */}
          <div style={{ background:"white", borderRadius:12, padding:16, marginBottom:14, boxShadow:"0 1px 6px rgba(0,0,0,0.07)" }}>
            <div style={{ fontSize:14, fontWeight:700, color:"#1e3a5f", marginBottom:4 }}>💵 Part Payment</div>
            <div style={{ fontSize:11, color:"#6b7280", marginBottom:12 }}>Customer pays extra toward principal, sees two outcomes:</div>

            <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, marginBottom:6 }}>
              <span style={{ fontWeight:600, color:"#374151" }}>Extra payment amount</span>
              <span style={{ fontWeight:800, color:"#1d4ed8" }}>{fmtR(extra)}</span>
            </div>
            <input type="range" min={0} max={maxExtra} step={5000} value={extra}
              onChange={e => setCalcExtra(+e.target.value)}
              style={{ width:"100%", accentColor:"#1d4ed8" }} />
            <div style={{ display:"flex", justifyContent:"space-between", fontSize:10, color:"#9ca3af", marginTop:2 }}>
              <span>₹0</span>
              <span>up to {fmtR(maxExtra)} (outstanding)</span>
            </div>

            {extra > 0 ? (
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginTop:14 }}>
                <div style={{ background:"#f0fdf4", borderRadius:10, padding:12, border:"1px solid #86efac" }}>
                  <div style={{ fontSize:10, fontWeight:700, color:"#15803d", marginBottom:6, textTransform:"uppercase", letterSpacing:.3 }}>① Keep EMI</div>
                  <div style={{ fontSize:10, color:"#065f46" }}>New tenure</div>
                  <div style={{ fontSize:18, fontWeight:800, color:"#15803d" }}>{newTenureSameEmi} mo</div>
                  <div style={{ fontSize:9, color:"#065f46", marginTop:2 }}>was {remainingMonths} mo · saves {remainingMonths - newTenureSameEmi} mo</div>
                  <div style={{ marginTop:8, paddingTop:8, borderTop:"1px dashed #86efac" }}>
                    <div style={{ fontSize:10, color:"#065f46" }}>Interest saved</div>
                    <div style={{ fontSize:14, fontWeight:800, color:"#16a34a" }}>{fmt(Math.max(0, interestSavedOpt1))}</div>
                  </div>
                </div>
                <div style={{ background:"#eff6ff", borderRadius:10, padding:12, border:"1px solid #93c5fd" }}>
                  <div style={{ fontSize:10, fontWeight:700, color:"#1e40af", marginBottom:6, textTransform:"uppercase", letterSpacing:.3 }}>② Reduce EMI</div>
                  <div style={{ fontSize:10, color:"#1e3a5f" }}>New monthly EMI</div>
                  <div style={{ fontSize:18, fontWeight:800, color:"#1d4ed8" }}>{fmt(newEmi)}</div>
                  <div style={{ fontSize:9, color:"#1e40af", marginTop:2 }}>was {fmt(plan.emi)} · same {remainingMonths} mo tenure</div>
                  <div style={{ marginTop:8, paddingTop:8, borderTop:"1px dashed #93c5fd" }}>
                    <div style={{ fontSize:10, color:"#1e40af" }}>Interest saved</div>
                    <div style={{ fontSize:14, fontWeight:800, color:"#2563eb" }}>{fmt(Math.max(0, interestSavedOpt2))}</div>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ marginTop:14, padding:"10px 12px", background:"#f9fafb", borderRadius:8, fontSize:11, color:"#9ca3af", textAlign:"center" }}>
                Slide the bar above to see the impact of a part payment.
              </div>
            )}
          </div>

          <div style={{ background:"#fef9c3", borderRadius:10, padding:"10px 12px", fontSize:11, color:"#713f12", lineHeight:1.5, marginBottom:18 }}>
            ℹ️ Calculated at {cfg.interest}% p.a. over {cfg.tenure}-month original tenure. Real bank may apply foreclosure/prepayment charges (typically 2–4% on outstanding) — confirm with the lender. r value used: {(r*100).toFixed(4)}% monthly.
          </div>
        </>
      );
    }

    // ROI page
    return (
      <>
        <div style={{ background:"white", borderRadius:12, padding:16, marginBottom:14, boxShadow:"0 1px 6px rgba(0,0,0,0.07)" }}>
          <div style={{ fontSize:14, fontWeight:700, color:"#1e3a5f", marginBottom:3 }}>📈 Monthly Outflow</div>
          <div style={{ fontSize:11, color:"#9ca3af", marginBottom:10 }}>EMI + grid bill vs no solar</div>
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={chartData} margin={{ top:5, right:5, bottom:5, left:0 }}>
              <XAxis dataKey="name" tick={{ fontSize:10 }} />
              <YAxis tick={{ fontSize:10 }} tickFormatter={v => "₹"+(v/1000).toFixed(0)+"k"} width={42} />
              <Tooltip formatter={(v, n) => [fmt(Number(v)), n==="grid"?"Grid Bill":"Monthly EMI"]} labelStyle={{ fontWeight:700 }} />
              <Legend formatter={v => v==="grid"?"Grid Bill":"Monthly EMI"} wrapperStyle={{ fontSize:11 }} />
              <Bar dataKey="grid" stackId="a" name="grid">
                {chartData.map((_,i) => <Cell key={i} fill={i===0?"#dc2626":"#fca5a5"} />)}
              </Bar>
              <Bar dataKey="emi" stackId="a" name="emi" fill="#3b82f6" radius={[6,6,0,0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div style={{ background:"white", borderRadius:12, padding:16, marginBottom:14, boxShadow:"0 1px 6px rgba(0,0,0,0.07)" }}>
          <div style={{ fontSize:14, fontWeight:700, color:"#1e3a5f", marginBottom:3 }}>📉 25-Year Cumulative Cost</div>
          <div style={{ fontSize:11, color:"#9ca3af", marginBottom:10 }}>Where a solar line crosses below red = payback</div>
          <ResponsiveContainer width="100%" height={210}>
            <LineChart data={projection} margin={{ top:5, right:5, bottom:5, left:0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
              <XAxis dataKey="year" tick={{ fontSize:10 }} />
              <YAxis tick={{ fontSize:10 }} tickFormatter={v => "₹"+(v/100000).toFixed(0)+"L"} width={46} />
              <Tooltip
                formatter={(v, n) => [fmtL(Number(v)), n==="noSolar"?"No Solar":n==="p30"?"30% Down":n==="p50"?"50% Down":"Full Payment"]}
                labelFormatter={y => `Year ${y}`} />
              <Legend formatter={v => v==="noSolar"?"No Solar":v==="p30"?"30%":v==="p50"?"50%":"Full"} wrapperStyle={{ fontSize:11 }} />
              <Line type="monotone" dataKey="noSolar" stroke="#dc2626" strokeWidth={2.5} dot={false} />
              <Line type="monotone" dataKey="p30"     stroke="#f59e0b" strokeWidth={2.5} dot={false} />
              <Line type="monotone" dataKey="p50"     stroke="#10b981" strokeWidth={2.5} dot={false} />
              <Line type="monotone" dataKey="full"    stroke="#3b82f6" strokeWidth={2.5} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div style={{ background:"linear-gradient(135deg,#fef3c7,#fde68a)", borderRadius:12, padding:14, marginBottom:14, border:"1px solid #fcd34d" }}>
          <div style={{ fontSize:14, fontWeight:700, color:"#78350f", marginBottom:3 }}>💰 25-Year Net Savings</div>
          <div style={{ fontSize:11, color:"#92400e", marginBottom:10 }}>Total money saved vs no-solar</div>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:8 }}>
            {([
              ["30% Down", yearlySavings.p30, "#f59e0b"],
              ["50% Down", yearlySavings.p50, "#10b981"],
              ["Full Pay", yearlySavings.full, "#3b82f6"],
            ] as [string, number, string][]).map(([l,v,c]) => (
              <div key={l} style={{ background:"white", borderRadius:10, padding:"10px 12px", borderTop:`4px solid ${c}` }}>
                <div style={{ fontSize:10, color:"#6b7280", fontWeight:600 }}>{l}</div>
                <div style={{ fontSize:16, fontWeight:800, color:c, marginTop:3 }}>{fmtL(v)}</div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ background:"#fef9c3", borderRadius:10, padding:"10px 12px", fontSize:11, color:"#713f12", lineHeight:1.5 }}>
          ⚠️ Estimates: ₹{cfg.tariff}/unit · {cfg.genPerKw} units/kW/mo · {cfg.interest}% p.a. · {cfg.tenure} mo. Site survey required.
        </div>
      </>
    );
  };

  return (
    <div style={{ fontFamily:"'Segoe UI',sans-serif", background:"#f1f5f9", minHeight:"100vh", padding:"16px 14px", paddingTop:"max(16px, env(safe-area-inset-top))", paddingBottom:"max(8px, env(safe-area-inset-bottom))", boxSizing:"border-box" }}>
    <div style={{ maxWidth:880, margin:"0 auto", width:"100%" }}>

      {/* HERO HEADER */}
      <div style={{ position:"relative", borderRadius:18, overflow:"hidden", marginBottom:10, boxShadow:"0 10px 28px rgba(15,45,74,0.28)", background:"linear-gradient(135deg,#0a1f3a 0%, #133a5e 50%, #1a5c3a 100%)", flexShrink:0 }}>
        {/* radial sun accent */}
        <div style={{ position:"absolute", top:-50, right:-50, width:180, height:180, borderRadius:"50%", background:"radial-gradient(circle, rgba(251,191,36,0.35), transparent 65%)", pointerEvents:"none" }} />
        <div style={{ padding:"18px 18px 12px", position:"relative", zIndex:1, display:"flex", alignItems:"center", gap:14 }}>
          {/* Custom SVG GV monogram */}
          <svg viewBox="0 0 100 70" width="78" height="55" xmlns="http://www.w3.org/2000/svg" style={{ flexShrink:0 }}>
            <defs>
              <linearGradient id="goldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#fde68a"/>
                <stop offset="55%" stopColor="#fbbf24"/>
                <stop offset="100%" stopColor="#f59e0b"/>
              </linearGradient>
            </defs>
            {/* tiny sun above V */}
            <circle cx="80" cy="9" r="4.5" fill="url(#goldGrad)"/>
            <g stroke="#fbbf24" strokeWidth="1.2" strokeLinecap="round" fill="none">
              <line x1="80" y1="0" x2="80" y2="3"/>
              <line x1="71" y1="9" x2="73.5" y2="9"/>
              <line x1="87" y1="9" x2="89.5" y2="9"/>
              <line x1="74" y1="3" x2="76" y2="5"/>
              <line x1="84" y1="5" x2="86" y2="3"/>
            </g>
            {/* G */}
            <text x="0" y="64" fontFamily="'Segoe UI', sans-serif" fontWeight="900" fontSize="62" fill="white" letterSpacing="-3">G</text>
            {/* V in gold */}
            <text x="50" y="64" fontFamily="'Segoe UI', sans-serif" fontWeight="900" fontSize="62" fill="url(#goldGrad)" letterSpacing="-3">V</text>
          </svg>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:13, fontWeight:800, color:"white", letterSpacing:2, textTransform:"uppercase" }}>Energy Solutions</div>
            <div style={{ fontSize:11, color:"rgba(253,224,71,0.92)", fontStyle:"italic", marginTop:3, fontWeight:500 }}>Solar made simple</div>
          </div>
        </div>
        <div style={{ background:"rgba(0,0,0,0.25)", padding:"8px 14px", display:"flex", justifyContent:"space-between", alignItems:"center", flexWrap:"wrap", gap:6, borderTop:"1px solid rgba(255,255,255,0.08)" }}>
          <div style={{ color:"white", display:"flex", flexWrap:"wrap", gap:6, alignItems:"center", minWidth:0 }}>
            <span style={{ fontSize:12, fontWeight:600 }}>Solar ROI Calculator</span>
            {syncSource !== "loading" && (
              <span style={{ fontSize:9, background:"rgba(255,255,255,0.15)", padding:"1px 7px", borderRadius:10 }}>
                {syncSource === "remote" ? "☁ live" : syncSource === "cached" ? "⌚ cached" : "📦 offline"}
              </span>
            )}
            {refreshMsg && (
              <span style={{ fontSize:10, background:"rgba(16,185,129,0.3)", padding:"2px 8px", borderRadius:10, fontWeight:600 }}>{refreshMsg}</span>
            )}
          </div>
          <div style={{ display:"flex", gap:6 }}>
            <button onClick={doRefresh} disabled={refreshing} title="Refresh"
              style={{ background:"rgba(255,255,255,0.15)", border:"1px solid rgba(255,255,255,0.3)", color:"white", borderRadius:7, padding:"5px 10px", cursor: refreshing ? "wait" : "pointer", fontSize:12, opacity: refreshing ? 0.7 : 1 }}>
              <span style={{ display:"inline-block", animation: refreshing ? "spin 1s linear infinite" : "none" }}>↻</span>
              {refreshing ? "" : ""}
            </button>
            {ADMIN && (
              <button onClick={() => setShowAdmin(s=>!s)}
                style={{ background:"rgba(255,255,255,0.15)", border:"1px solid rgba(255,255,255,0.3)", color:"white", borderRadius:7, padding:"5px 10px", cursor:"pointer", fontSize:12 }}>
                ⚙️
              </button>
            )}
          </div>
        </div>
      </div>

      {ADMIN && showAdmin ? (
        <div style={{ background:"white", borderRadius:14, marginBottom:16, overflow:"hidden", boxShadow:"0 4px 20px rgba(0,0,0,0.1)", border:"2px solid #f59e0b" }}>
          <div style={{ background:"linear-gradient(90deg,#78350f,#92400e)", padding:"14px 20px", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <div style={{ color:"white", fontWeight:700, fontSize:15 }}>⚙️ Admin — Pricing & Cost</div>
            {unlocked && <button onClick={() => { setUnlocked(false); setPass(""); }}
              style={{ background:"rgba(255,255,255,0.2)", border:"none", color:"white", borderRadius:6, padding:"5px 12px", cursor:"pointer", fontSize:12 }}>🔒 Lock</button>}
          </div>

          {!unlocked ? (
            <div style={{ padding:24 }}>
              <div style={{ fontSize:13, color:"#6b7280", marginBottom:12 }}>Enter admin password to edit pricing parameters.</div>
              <div style={{ display:"flex", gap:10, maxWidth:340 }}>
                <input type="password" placeholder="Password" value={pass}
                  onChange={e => { setPass(e.target.value); setPassErr(false); }}
                  onKeyDown={e => { if(e.key==="Enter"){ if(pass==="solar123"){ setUnlocked(true); setPass(""); } else setPassErr(true); }}}
                  style={{ flex:1, padding:"9px 12px", borderRadius:8, border:`1.5px solid ${passErr?"#ef4444":"#d1d5db"}`, fontSize:14 }} />
                <button onClick={() => { if(pass==="solar123"){ setUnlocked(true); setPass(""); } else setPassErr(true); }}
                  style={{ background:"#f59e0b", color:"white", border:"none", borderRadius:8, padding:"9px 18px", cursor:"pointer", fontWeight:700 }}>Unlock</button>
              </div>
              {passErr && <div style={{ color:"#ef4444", fontSize:12, marginTop:6 }}>Incorrect password.</div>}
            </div>
          ) : (
            <div style={{ padding:20 }}>

              <div style={{ background:"#eff6ff", border:"1px solid #bfdbfe", borderRadius:8, padding:"10px 14px", marginBottom:16, fontSize:12, color:"#1e40af" }}>
                <strong>How to publish to sales (no APK rebuild):</strong> edit values below to preview → click <em>📋 Copy for Firebase</em> → open Firebase Console → Remote Config → edit <code>solar_defaults</code> → paste → <strong>Publish changes</strong>. Sales gets new values within 1 hour on next app open.
              </div>

              <div style={{ marginBottom:20 }}>
                <div style={{ fontSize:12, fontWeight:700, color:"#374151", marginBottom:10, textTransform:"uppercase", letterSpacing:.5 }}>📦 Component Costs</div>
                <div style={{ border:"1px solid #e5e7eb", borderRadius:10, overflow:"hidden" }}>
                  <div style={{ display:"grid", gridTemplateColumns:"2fr 1.1fr 1.1fr 1.1fr", background:"#f9fafb", padding:"8px 14px", fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:.4, borderBottom:"1px solid #e5e7eb" }}>
                    <span>Component</span><span>Basis</span><span style={{ textAlign:"right" }}>Rate</span><span style={{ textAlign:"right" }}>Total ({d.sysKw} kW)</span>
                  </div>
                  {COST_ROWS.map((row, i) => (
                    <div key={row.key} style={{ display:"grid", gridTemplateColumns:"2fr 1.1fr 1.1fr 1.1fr", padding:"10px 14px", alignItems:"center", background:i%2===0?"white":"#fafafa", borderBottom:"1px solid #f3f4f6" }}>
                      <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                        <span style={{ fontSize:16 }}>{row.icon}</span>
                        <div>
                          <div style={{ fontWeight:600, fontSize:13, color:"#1f2937" }}>{row.label}</div>
                          <div style={{ fontSize:10, color:"#9ca3af" }}>{row.unit}</div>
                        </div>
                      </div>
                      <div style={{ fontSize:11, color:"#6b7280" }}>{row.type==="wp"?"Per Wp":row.type==="perkw"?"Per kW":"Fixed"}</div>
                      <div style={{ textAlign:"right" }}>
                        <input type="number" value={cfg[row.key]} onChange={e => setC(row.key, e.target.value)}
                          style={{ width:88, padding:"6px 8px", borderRadius:6, border:"1.5px solid #d1d5db", fontSize:13, textAlign:"right", fontWeight:600 }} />
                      </div>
                      <div style={{ textAlign:"right", fontWeight:700, fontSize:13, color:"#1f2937" }}>
                        {fmtR(d.breakdown.find(r=>r.key===row.key)?.total||0)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ marginBottom:20 }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
                  <div style={{ fontSize:12, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:.5 }}>⚡ Inverter Pricing (Capacity Slabs)</div>
                  <div style={{ fontSize:11, color:"#6b7280" }}>Auto-selects by system size</div>
                </div>
                <div style={{ border:"1px solid #e5e7eb", borderRadius:10, overflow:"hidden" }}>
                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1.4fr 1.4fr auto", background:"#f9fafb", padding:"8px 14px", fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:.4, borderBottom:"1px solid #e5e7eb" }}>
                    <span>#</span><span>Capacity (up to kW)</span><span>Inverter Price (₹)</span><span></span>
                  </div>

                  {sortedSlabs.map((s, i) => {
                    const isActive = d.matchedSlab?.id === s.id;
                    const isEdit   = editSlab?.id === s.id;
                    return (
                      <div key={s.id} style={{ display:"grid", gridTemplateColumns:"1fr 1.4fr 1.4fr auto", padding:"10px 14px", alignItems:"center", background: isActive ? "#ecfdf5" : i%2===0 ? "white" : "#fafafa", borderBottom:"1px solid #f3f4f6", borderLeft: isActive ? "4px solid #10b981" : "4px solid transparent" }}>
                        <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                          <span style={{ fontSize:12, color:"#9ca3af" }}>Slab {i+1}</span>
                          {isActive && <span style={{ background:"#10b981", color:"white", fontSize:9, fontWeight:700, borderRadius:10, padding:"1px 7px" }}>ACTIVE</span>}
                        </div>
                        {isEdit && editSlab ? (<>
                          <div style={{ paddingRight:8 }}>
                            <input type="number" value={editSlab.upToKw}
                              onChange={e => setEditSlab(es => es ? ({ ...es, upToKw: parseFloat(e.target.value)||0 }) : es)}
                              style={{ width:"100%", padding:"5px 8px", borderRadius:6, border:"1.5px solid #3b82f6", fontSize:13, boxSizing:"border-box" }} />
                          </div>
                          <div style={{ paddingRight:8 }}>
                            <input type="number" value={editSlab.price}
                              onChange={e => setEditSlab(es => es ? ({ ...es, price: parseFloat(e.target.value)||0 }) : es)}
                              style={{ width:"100%", padding:"5px 8px", borderRadius:6, border:"1.5px solid #3b82f6", fontSize:13, boxSizing:"border-box" }} />
                          </div>
                          <div style={{ display:"flex", gap:6 }}>
                            <button onClick={saveSlab} style={{ background:"#10b981", color:"white", border:"none", borderRadius:6, padding:"5px 10px", cursor:"pointer", fontSize:12, fontWeight:700 }}>✓</button>
                            <button onClick={() => setEditSlab(null)} style={{ background:"#6b7280", color:"white", border:"none", borderRadius:6, padding:"5px 10px", cursor:"pointer", fontSize:12 }}>✕</button>
                          </div>
                        </>) : (<>
                          <div style={{ fontWeight:600, fontSize:14, color:"#1f2937" }}>≤ {s.upToKw} kW</div>
                          <div style={{ fontWeight:700, fontSize:14, color: isActive ? "#065f46" : "#1f2937" }}>{fmtR(s.price)}</div>
                          <div style={{ display:"flex", gap:6 }}>
                            <button onClick={() => setEditSlab({ ...s })} style={{ background:"#eff6ff", color:"#3b82f6", border:"1px solid #bfdbfe", borderRadius:6, padding:"4px 10px", cursor:"pointer", fontSize:12 }}>Edit</button>
                            <button onClick={() => delSlab(s.id)} style={{ background:"#fef2f2", color:"#ef4444", border:"1px solid #fecaca", borderRadius:6, padding:"4px 8px", cursor:"pointer", fontSize:12 }}>✕</button>
                          </div>
                        </>)}
                      </div>
                    );
                  })}

                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1.4fr 1.4fr auto", padding:"10px 14px", alignItems:"center", background:"#fffbeb", borderTop:"2px dashed #fcd34d" }}>
                    <div style={{ fontSize:12, color:"#92400e", fontWeight:600 }}>+ New Slab</div>
                    <div style={{ paddingRight:8 }}>
                      <input type="number" placeholder="Up to kW" value={newSlab.upToKw}
                        onChange={e => setNewSlab(n => ({ ...n, upToKw:e.target.value }))}
                        style={{ width:"100%", padding:"5px 8px", borderRadius:6, border:"1.5px solid #fcd34d", fontSize:13, boxSizing:"border-box" }} />
                    </div>
                    <div style={{ paddingRight:8 }}>
                      <input type="number" placeholder="Price (₹)" value={newSlab.price}
                        onChange={e => setNewSlab(n => ({ ...n, price:e.target.value }))}
                        style={{ width:"100%", padding:"5px 8px", borderRadius:6, border:"1.5px solid #fcd34d", fontSize:13, boxSizing:"border-box" }}
                        onKeyDown={e => e.key==="Enter" && addSlab()} />
                    </div>
                    <button onClick={addSlab} style={{ background:"#f59e0b", color:"white", border:"none", borderRadius:6, padding:"6px 14px", cursor:"pointer", fontWeight:700, fontSize:13 }}>Add</button>
                  </div>

                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1.4fr 1.4fr auto", padding:"10px 14px", background:"#fef3c7", borderTop:"2px solid #f59e0b" }}>
                    <div style={{ fontWeight:700, fontSize:13, color:"#92400e", gridColumn:"1/3" }}>
                      Inverter Cost for {d.sysKw} kW system
                      {d.matchedSlab ? <span style={{ fontWeight:400, fontSize:11, marginLeft:6 }}>(≤ {d.matchedSlab.upToKw} kW slab)</span> : <span style={{ color:"#ef4444" }}> — No slab covers this size!</span>}
                    </div>
                    <div></div>
                    <div style={{ textAlign:"right", fontWeight:800, fontSize:14, color:"#92400e" }}>{fmtR(d.inverterCost)}</div>
                  </div>
                </div>
              </div>

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16, marginBottom:14 }}>
                <div style={{ border:"2px solid #3b82f6", borderRadius:10, padding:16, background:"#eff6ff" }}>
                  <div style={{ fontSize:12, fontWeight:700, color:"#1e40af", marginBottom:12, textTransform:"uppercase", letterSpacing:.5 }}>💰 Selling Price</div>
                  <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:10 }}>
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:11, color:"#6b7280", marginBottom:4 }}>Rate per kW (₹)</div>
                      <input type="number" value={cfg.sellPerKw} onChange={e => setC("sellPerKw", e.target.value)}
                        style={{ width:"100%", padding:"9px 12px", borderRadius:8, border:"2px solid #3b82f6", fontSize:16, fontWeight:800, boxSizing:"border-box", color:"#1e40af" }} />
                    </div>
                    <div style={{ textAlign:"center", color:"#9ca3af", fontWeight:700, marginTop:18 }}>×</div>
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:11, color:"#6b7280", marginBottom:4 }}>System Size</div>
                      <div style={{ padding:"9px 12px", borderRadius:8, border:"1.5px solid #d1d5db", fontSize:16, fontWeight:800, background:"#f9fafb", color:"#374151" }}>{d.sysKw} kW</div>
                    </div>
                  </div>
                  <div style={{ background:"#dbeafe", borderRadius:8, padding:"10px 14px", display:"flex", justifyContent:"space-between", marginBottom:6 }}>
                    <span style={{ fontSize:12, color:"#1e40af", fontWeight:600 }}>Selling Price</span>
                    <span style={{ fontSize:18, fontWeight:800, color:"#1d4ed8" }}>{fmtR(d.sellPrice)}</span>
                  </div>
                  <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, color:"#6b7280", marginBottom:4 }}>
                    <span>Actual Cost</span><span style={{ fontWeight:700, color:"#1f2937" }}>{fmtR(d.actualCost)}</span>
                  </div>
                  <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, color:"#6b7280", marginBottom:4 }}>
                    <span>Gross Profit</span><span style={{ fontWeight:700, color: d.grossProfit>=0?"#16a34a":"#dc2626" }}>{fmtR(d.grossProfit)}</span>
                  </div>
                  <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, color:"#6b7280" }}>
                    <span>Margin %</span><span style={{ fontWeight:700 }}>{d.actualCost>0?((d.grossProfit/d.actualCost)*100).toFixed(1):0}%</span>
                  </div>
                </div>

                <div style={{ border:"1px solid #e5e7eb", borderRadius:10, padding:16, background:"white" }}>
                  <div style={{ fontSize:12, fontWeight:700, color:"#374151", marginBottom:12, textTransform:"uppercase", letterSpacing:.5 }}>🏦 Finance Defaults</div>
                  {([["Interest Rate (% p.a.)","interest"],["EMI Tenure (months)","tenure"],["Default Tariff (₹/unit)","tariff"],["Generation (units/kW/mo)","genPerKw"]] as [string, keyof Cfg][]).map(([lbl,k]) => (
                    <div key={k} style={{ marginBottom:10 }}>
                      <div style={{ fontSize:11, color:"#6b7280", marginBottom:4 }}>{lbl}</div>
                      <input type="number" value={cfg[k]} onChange={e => { setC(k, e.target.value); if (k === "tariff") setTariffInput(e.target.value); }}
                        style={{ width:"100%", padding:"7px 10px", borderRadius:7, border:"1.5px solid #d1d5db", fontSize:14, boxSizing:"border-box" }} />
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ marginBottom:14, padding:14, background:"#f0fdf4", borderRadius:10, border:"1px solid #86efac" }}>
                <div style={{ fontSize:12, fontWeight:700, color:"#065f46", marginBottom:8, textTransform:"uppercase", letterSpacing:.5 }}>📲 Business WhatsApp (for lead capture)</div>
                <input type="tel" value={businessWhatsapp} onChange={e => setBusinessWhatsapp(e.target.value)}
                  placeholder="+919876543210 (with country code, no spaces)"
                  style={{ width:"100%", padding:"9px 12px", borderRadius:7, border:"1.5px solid #86efac", fontSize:14, boxSizing:"border-box", background:"white" }} />
                <div style={{ fontSize:10, color:"#065f46", marginTop:4 }}>Leads from the Quote page will be sent here via WhatsApp. Include country code (+91 for India).</div>
              </div>

              <div style={{ display:"flex", gap:10, flexWrap:"wrap", alignItems:"center" }}>
                <button onClick={exportDefaults}
                  style={{ background:"#10b981", color:"white", border:"none", borderRadius:8, padding:"10px 20px", cursor:"pointer", fontSize:14, fontWeight:700 }}>
                  📋 Copy for Firebase
                </button>
                <a href="https://console.firebase.google.com/project/gv-solar-configs/config" target="_blank" rel="noopener noreferrer"
                  style={{ background:"#3b82f6", color:"white", textDecoration:"none", borderRadius:8, padding:"10px 16px", fontSize:13, fontWeight:600 }}>
                  ↗ Open Firebase
                </a>
                <button onClick={() => { setCfg(DEFAULT_CFG); setSlabs(DEFAULT_SLABS); setTariffInput(String(DEFAULT_CFG.tariff)); }}
                  style={{ background:"#f3f4f6", color:"#374151", border:"1px solid #d1d5db", borderRadius:8, padding:"8px 18px", cursor:"pointer", fontSize:13, fontWeight:600 }}>
                  ↺ Reset
                </button>
                {exportToast && <span style={{ fontSize:12, color:"#065f46", background:"#d1fae5", padding:"6px 12px", borderRadius:6, fontWeight:600 }}>{exportToast}</span>}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* sticky tab nav */}
          <div style={{ position:"sticky", top:0, zIndex:10, background:"#f1f5f9", padding:"6px 0 10px", margin:"0 -2px 4px", display:"flex", gap:6 }}>
            {PAGES.map((p, i) => (
              <button key={p.id} onClick={() => goToSection(p.id)}
                style={{ flex:1, padding:"9px 8px", borderRadius:10, border:`1.5px solid ${page === i ? "#1a5c3a" : "#e5e7eb"}`, background: page === i ? "#1a5c3a" : "white", color: page === i ? "white" : "#6b7280", cursor:"pointer", fontSize:13, fontWeight: page === i ? 700 : 500, transition:"all 0.2s", boxShadow: page === i ? "0 2px 8px rgba(26,92,58,0.25)" : "0 1px 2px rgba(0,0,0,0.04)" }}>
                <span style={{ marginRight:4 }}>{p.icon}</span>{p.label}
              </button>
            ))}
          </div>

          {/* vertical sections (anchor targets) */}
          {PAGES.map(p => (
            <section key={p.id} id={p.id} data-section={p.id} style={{ scrollMarginTop:80, marginBottom:18 }}>
              {pageContent(p.id)}
            </section>
          ))}

          {/* footer — bottom of page, after all sections */}
          <div style={{ marginTop:8, padding:"22px 16px 14px", textAlign:"center", borderTop:"1px solid #e5e7eb" }}>
            <div style={{ display:"inline-flex", alignItems:"center", gap:10, marginBottom:4 }}>
              <div style={{ width:32, height:32, borderRadius:9, background:"linear-gradient(135deg,#fde68a,#f59e0b)", display:"flex", alignItems:"center", justifyContent:"center", boxShadow:"0 2px 6px rgba(251,191,36,0.35)" }}>
                <span style={{ fontSize:14, fontWeight:900, color:"#0f2d4a", letterSpacing:-.8 }}>GV</span>
              </div>
              <div style={{ textAlign:"left" }}>
                <div style={{ fontSize:14, fontWeight:800, color:"#0f2d4a", letterSpacing:.3 }}>Energy Solutions</div>
                <div style={{ fontSize:9, color:"#f59e0b", fontWeight:700, letterSpacing:1.2, textTransform:"uppercase" }}>Solar made simple</div>
              </div>
            </div>
            <div style={{ fontSize:10, color:"#9ca3af", marginTop:14 }}>© {new Date().getFullYear()} GV Energy Solutions · All rights reserved</div>
            <div style={{ fontSize:9, color:"#9ca3af", marginTop:4 }}>Quotations indicative · Final pricing subject to site survey</div>
          </div>
        </>
      )}
    </div>
    </div>
  );
}
