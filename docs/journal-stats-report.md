# รายงานงานสถิติ Journal — EBW / XAUUSDreplay

วันที่ทดสอบ: 30 พ.ย. 2026 · โปรเจกต์: `Build Program/ebw-forex-preview` · ไม่แตะ `EBW.Company`

## 1. สรุปสั้น

เพิ่มแผง **สถิติ Journal** ที่คำนวณจากออเดอร์ที่ปิดครบแล้วจริงใน Replay:

- จำนวนเทรด, win rate, average win/loss, profit factor, expectancy ต่อเทรด, ผลรวม R
- Equity curve สะสม R (SVG, ไม่เพิ่ม dependency)
- สถิติแยกตาม Setup/Tag และตาม Session (เวลาไทย)
- ตัวกรอง วันล่าสุด / สัปดาห์ล่าสุด / 30 วัน / ทั้งหมด
- Daily / Weekly review
- บันทึก snapshot สถิติลง IndexedDB ผ่าน `meta` store เดิม
- เพิ่มช่อง Setup/Tag ในตาราง Trade journal และการ์ดมือถือ
- รองรับมือถือ: การ์ด 2 คอลัมน์, ตารางเลื่อนแนวนอน, แผงสถิติเต็มความกว้าง

## 2. โมเดลข้อมูลเดิม: มีอะไร / ขาดอะไร

**มีอยู่แล้ว**

- `Trade` มี `id, side, entry, time, lots, remaining, initialSL, sl, tp, risk, pnl, exits`
- `simulate()` คืน `closed`, `pnl`, `totalR`, `winRate`, `curve` ของทั้งรอบ
- `Session.notes` เก็บโน้ตต่อออเดอร์ และ session ถูกบันทึกลง IndexedDB ผ่าน `storage.ts`
- หน้า Journal เดิมมีตารางประวัติและ Equity curve ของบัญชี (USD)

**ที่ขาด**

- ไม่มีฟิลด์ setup/tag ต่อออเดอร์ จึงแยกสถิติตามแผนเทรดไม่ได้
- `totalR` ของ engine รวมออเดอร์ที่ยังเปิด (floating) ไม่ใช่ผลรวม R ของออเดอร์ที่ปิดแล้วอย่างเดียว
- ไม่มี profit factor, expectancy, average win/loss, สถิติตาม session หรือ daily/weekly review
- ไม่มี snapshot สถิติที่คำนวณแล้วเก็บลง IndexedDB
- ไม่มีตัวกรองช่วงเวลาเฉพาะสถิติ Journal

## 3. ไฟล์ที่แตะ

| ไฟล์ | งาน |
|---|---|
| `src/lib/journal-stats.ts` | โมดูลคำนวณสถิติล้วน (ไม่ผูก React) |
| `src/components/journal-stats-panel.tsx` | แผงสถิติ, equity curve, ตัวกรอง, review, persistence |
| `src/components/replay-app.tsx` | วางแผงในหน้า Journal, ช่อง Setup/Tag, datalist |
| `src/components/trade-cards.tsx` | ช่อง Setup/Tag ในการ์ดมือถือ |
| `src/lib/storage.ts` | schema `setups` + `saveJournalStats` / `loadJournalStats` |
| `src/lib/engine.ts` | เพิ่ม `Session.setups?` |
| `src/styles.css` | สไตล์แผงสถิติและ responsive |
| `tests/journal-stats.test.mjs` | เทสต์สูตรและ IndexedDB |
| `package.json` | เพิ่มไฟล์เทสต์ใน `npm test` |

## 4. สูตรที่ใช้

- `risk_i = |entry_i - initialSL_i| × lots_i × contractSize` (ความเสี่ยงแรกตอนเปิด)
- `R_i = pnl_i / risk_i` (ถ้า `risk_i <= 0` ใช้ 0)
- `win rate = จำนวนเทรดที่ pnl > 0 / จำนวนเทรดที่ปิดแล้ว × 100`
- `average win = gross profit / จำนวนเทรดชนะ`
- `average loss = gross loss / จำนวนเทรดแพ้` (แสดงเป็นค่าบวก)
- `profit factor = gross profit / gross loss`; ถ้าไม่มีขาดทุนแสดง `∞`; ถ้าไม่มีเทรดแสดง `—`
- `expectancy = total P&L / จำนวนเทรดที่ปิดแล้ว`
- `expectancy R = total R / จำนวนเทรดที่ปิดแล้ว`
- `total R = Σ R_i`
- Equity curve = cumulative R เรียงตามเวลาที่ออเดอร์ปิดครบ (`exits` ครั้งสุดท้าย)
- ออเดอร์ที่ยังเปิด (`remaining > 0`) ถูกตัดออกทุกสูตร

ช่วงเวลา: `วันล่าสุด` / `สัปดาห์ล่าสุด` อิงจากวัน/สัปดาห์ของออเดอร์ที่ปิดล่าสุด (เวลาไทย UTC+7) ไม่ใช่วันปัจจุบัน เพราะ Replay เป็นข้อมูลย้อนหลัง

Session (เวลาไทย): Asia 07:00–15:00 · London 15:00–20:00 · New York 20:00–04:00 · Late 04:00–07:00

## 5. ข้อมูลจริงที่ใช้ตรวจ

สร้างออเดอร์ในหน้า Replay จริง 7 ใบ (ปิดครบทุกใบ) ที่ `?mode=replay` → Journal โดยใช้ข้อมูล Eightcap 1m ของรอบ `XAUUSD Practice`
ดึงค่าจาก **Export CSV** เพื่อให้ได้ P&L/risk เต็ม precision (หน้าจอปัดทศนิยม 2 ตำแหน่ง)

| # | Side | เวลาเข้า (ไทย) | P&L (USD) | Risk (USD) | R | Setup | Session |
|---|---|---|---|---|---|---|---|
| 1 | BUY | 30 ก.ย. 10:46 | -19.38 | 96.520000 | -0.200787 | Breakout | Asia |
| 2 | SELL | 30 ก.ย. 10:48 | +3.61 | 96.520000 | +0.037402 | Pullback | Asia |
| 3 | BUY | 30 ก.ย. 10:50 | -8.17 | 96.710000 | -0.084479 | Breakout | Asia |
| 4 | SELL | 30 ก.ย. 10:52 | +12.73 | 96.520000 | +0.131890 | Reversal | Asia |
| 5 | BUY | 30 ก.ย. 10:54 | +22.04 | 96.710000 | +0.227898 | Pullback | Asia |
| 6 | BUY | 30 ก.ย. 20:01 | -7.60 | 97.470000 | -0.077973 | Breakout | New York |
| 7 | SELL | 30 ก.ย. 20:03 | +24.70 | 96.330000 | +0.256410 | Reversal | New York |

### คำนวณมือ

- ชนะ 4 ใบ, แพ้ 3 ใบ → win rate = 4/7 = **57.1429% → 57.1%**
- gross profit = 3.61 + 12.73 + 22.04 + 24.70 = **63.08**
- gross loss = 19.38 + 8.17 + 7.60 = **35.15**
- profit factor = 63.08 / 35.15 = **1.79459 → 1.79**
- average win = 63.08 / 4 = **15.77**
- average loss = 35.15 / 3 = **11.71667 → 11.72**
- total P&L = 63.08 - 35.15 = **27.93**
- expectancy = 27.93 / 7 = **3.99**
- total R = -0.200787 + 0.037402 - 0.084479 + 0.131890 + 0.227898 - 0.077973 + 0.256410 = **0.290360 → 0.29**
- expectancy R = 0.290360 / 7 = **0.041480 → 0.04**

## 6. เทียบมือกับบนหน้าจอ

| ตัวชี้วัด | คำนวณมือ | แผงสถิติบนจอ | ตรงกัน |
|---|---:|---:|---|
| จำนวนเทรด | 7 | 7 | ✓ |
| Win rate | 57.1% | 57.1% | ✓ |
| Average win | +15.77 | +$15.77 | ✓ |
| Average loss | 11.72 | −$11.72 | ✓ |
| Profit factor | 1.79 | 1.79 | ✓ |
| Expectancy | +3.99 | +$3.99 | ✓ |
| Expectancy R | +0.04 | +0.04 R | ✓ |
| Total R | +0.29 | +0.29 R | ✓ |
| Total P&L | +27.93 | +$27.93 | ✓ |

กลุ่ม Setup/Tag:

| Setup | เทรด | ชนะ | P&L | R |
|---|---:|---:|---:|---:|
| Breakout | 3 | 0 | -35.15 | -0.36 |
| Pullback | 2 | 2 | +25.65 | +0.27 |
| Reversal | 2 | 2 | +37.43 | +0.39 |

กลุ่ม Session:

| Session | เทรด | ชนะ | P&L | R |
|---|---:|---:|---:|---:|
| เอเชีย (07:00–15:00) | 5 | 60.0% | +10.83 | +0.11 |
| นิวยอร์ก (20:00–04:00) | 2 | 50.0% | +17.10 | +0.18 |

Daily review: พุธ 30 ก.ย. 2026 · 7 เทรด · 57.1% · PF 1.79 · +$27.93 · +0.29 R
Weekly review: สัปดาห์ 28 ก.ย.–04 ต.ค. 2026 · 7 เทรด · 57.1% · PF 1.79 · +$27.93 · +0.29 R

## 7. หลักฐานคำสั่ง

| คำสั่ง | ผล |
|---|---|
| `npx tsc --noEmit` | ผ่าน ไม่มี output |
| `npm test` | ผ่าน **146/146** (รวม `journal-stats.test.mjs` 10/10) |
| `npm run build` | ผ่าน `tsc` + `vite build` + `build-sw` |

เทสต์ใหม่ครอบ:
- สูตร expectancy, profit factor, win rate, average win/loss, total R
- ข้ามออเดอร์ที่ยังเปิด (`remaining > 0`)
- กรณีไม่มีออเดอร์: ไม่หารศูนย์, profit factor เป็น `null`, JSON ไม่มี `NaN`/`Infinity`
- กรณีชนะทั้งหมด/ไม่มีขาดทุน, risk = 0
- ตัวกรองวัน/สัปดาห์, กลุ่ม setup/session, daily/weekly review
- บันทึกและโหลด snapshot สถิติจาก IndexedDB (fake-indexeddb)

## 8. ภาพหน้าจอจริง

เก็บจากหน้า `http://127.0.0.1:5199/XAUUSDreplay/?mode=replay` → เมนู **Journal** หลังสร้างออเดอร์ปิด 7 ใบและติด Setup/Tag ครบ

- เดสก์ท็อป: [`docs/screenshots/journal-stats-desktop.png`](screenshots/journal-stats-desktop.png) — viewport 1400×1400
- มือถือ: [`docs/screenshots/journal-stats-mobile.png`](screenshots/journal-stats-mobile.png) — CSS width 390px (viewport จริง 375px เพราะ scrollbar), สูง 2000px เพื่อเก็บแผงครบ

ภาพทั้งสองเป็นหน้าเว็บจริง ไม่ใช่ mockup; ตัวเลขบนภาพตรงกับตารางข้อ 6

## 9. Deploy

- commit + push ขึ้น `main`: ดูสถานะล่าสุดในห้องงาน
- GitHub Actions `Deploy XAU Replay`: ดูสถานะล่าสุดในห้องงาน
- URL: https://basssg.github.io/XAUUSDreplay/

## 10. ข้อจำกัด / ยังไม่ทำ

- สถิติเป็น snapshot ที่คำนวณใหม่จาก `Session.commands` + ราคา; ไม่ได้ย้าย source of truth ไป IndexedDB (ตั้งใจให้ commands ยังเป็นแหล่งจริง)
- Snapshot เก็บเมื่อเปิดหน้า Journal (มี debounce 700ms) ไม่ได้เขียนทุกแท่งของ Replay
- กลุ่ม Session ใช้เวลาเข้าเทรดแบบไทยและแบ่งช่วงแบบไม่ทับซ้อน; ไม่ได้แยก London/New York overlap
- ยังไม่มี tag หลายตัวต่อออเดอร์ (รองรับ 1 setup/tag ต่อออเดอร์)
- ภาพหน้าจอเก็บจาก dev server ในเครื่อง; หน้า production ใช้โค้ดเดียวกันแต่ยังไม่ได้ถ่ายซ้ำหลัง deploy
