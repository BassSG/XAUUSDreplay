# XAUUSD.TV — มาตรฐาน Trading Desk

**Rule Version `TD-v2.0` · Snapshot 2 ธันวาคม 2026 (เวลาไทย)**

เอกสารอ้างอิงภายในสำหรับ XAUUSD.TV สำหรับใช้งานส่วนตัว ลำดับงานคือ Analysis → Decision → Execution → Audit ใช้ชื่อ **ปุ่มวิเศษ** สำหรับปุ่มเรียก AI ดู [gap และ roadmap](trading-desk-roadmap.md) สำหรับสถานะของแอปและลำดับงานพัฒนา

**ที่มา** · Baseline ของ Trading Desk คือรายงาน NY วันที่ 1 ธันวาคม 2026 เวลา 22:15 ICT และ Monthly Review v1.1 เดือนพฤศจิกายน รายงานต้นฉบับและหลักฐานส่วนตัวเก็บในพื้นที่ส่วนตัวของโครงการ

| ป้าย | ความหมาย |
| --- | --- |
| **CONFIRMED** | แหล่งข้อมูลระบุว่า Trading Desk ใช้กฎแล้ว หรือบันทึกเป็นข้อมูลในรายงานเดิม ผลตรวจของแอปอยู่ใน roadmap |
| **PROPOSED** | ข้อเสนอสำหรับแอปหรือวิธีวัดที่ยังไม่ผ่าน audit |
| **VERIFY** | ต้องได้ต้นฉบับ ค่าพารามิเตอร์ สเปก หรือผลเทียบก่อนนำไปใช้ |

## 1. กติกาหลัก · CONFIRMED

- ให้ราคาและ Market Structure ตัดสินก่อน แยก XAU/USD, DXY, SPDR/ETF และข่าว/มหภาคเป็นคนละชั้น
- แสดง Strategic (HTF), Tactical-Intraday และ Execution bias แยกกันทุกแผน ทิศทางที่มีหลักฐานกับความพร้อมของจุดเข้าเป็นคนละผลประเมิน
- ใช้ M15 เป็น setup ขั้นต่ำ และใช้ **M5 ปิดแท่งแล้ว** เป็น execution trigger M1 ใช้จับจังหวะ ห้ามสร้าง setup จาก M1/M5 เองหรือใช้สัญญาณ repaint และ RSI/Stoch เป็น auto entry
- แผนที่พร้อมประเมินต้องมี structural SL, **TP1 เดียว** และ net reward:risk อย่างน้อย **1.1:1** หลังต้นทุน ต้นฉบับเขียน risk:reward เป็น **1:1.1** คำนวณ gross และ net ต่อแผนโดยห้ามขยาย TP เพื่อให้ผ่าน
- ห้าม grid, DCA, martingale, averaging down, revenge trade, ไล่ impulse และขยาย SL เพื่อผ่านกติกา **WAIT / NO-TRADE** เป็นผลที่บันทึกได้
- เก็บ forecast ต้นฉบับตามเวลาเสมอ ให้การแก้เกิดเป็น revision ที่เชื่อมกลับได้ แยกการแตะโซน การเกิด trigger การ fill และผลลัพธ์ออกจากกัน

มาตรฐานล่าสุดในรายงาน NY ระบุ Single TP ให้ทุกแผนใช้ TP1 เดียวตามกติกาปัจจุบัน ข้อความ «TP เป็นขั้น» ในคำขอก่อนหน้านั้นเก็บเป็นประวัติที่มาของกฎ

## 2. รายงานและการตัดสินใจ · CONFIRMED

Baseline รายงาน v2.0 วันที่ 1 ธันวาคม 2026 รอบ NY 22:15 น. ใช้ 20 ส่วนตามลำดับ

| ลำดับ | ส่วนรายงาน |
| --- | --- |
| 01–05 | Executive Decision · Session-to-Session Comparison · Multi-Timeframe Bias · Market Phase & Volatility · EBW-Fibo / All Indy |
| 06–10 | DXY Confirmation Filter · SPDR Fund Flow · Gold News & Macro · News Source Quality Control · Daily SR & AMM Revalidation |
| 11–15 | Carry-over Levels & Strategic Price Map · Entry Idea · Wait Zone / No-Trade Zone · Trade Plan & RR Quality Control · Invalidation |
| 16–20 | Interactive Scenario Monitor · Preliminary Session Audit · Pre-Order Checklist · Operational Summary · Final Assessment |

สีรายงานและ UI ตามต้นฉบับคือ แดง = Bearish/Risk/Fail/Invalidation, เขียว = Bullish/Supportive/Pass, อำพัน = Wait/Caution/Pending, ฟ้า = Reference/Confirmation, เทา = Neutral/No-trade/Unverified

ตาราง Trade Plan แสดง Plan, Trigger, Entry/โซน, TP1, Structural SL/Cut, Gross RR, Net RR และผล RR Gate แยกจาก Execution Gate ให้เห็นเงื่อนไข DXY, No-Trade และ Invalidation ของแต่ละแผน การจำกัดแผนที่ใช้งานเป็น Primary หนึ่ง, Alternative หนึ่ง และ No-Trade เป็นข้อเสนอ IMP-DEC-02 ที่เก็บ Conditional Reserve แยกไว้

เกณฑ์รับรายงาน Asia, London และ NY คือแสดงครบ 20 ส่วนตามลำดับบนเดสก์ท็อปและมือถือ มี dashboard สถานะและตัวเลขหลัก, กราฟ Session-to-Session, แถบ Momentum/Volatility, Strategic Price Map, Trade Plan พร้อม RR QC, เครื่องคิด RR ที่เปลี่ยนค่าแล้วคำนวณได้, Scenario Monitor ที่ตอบสนองต่อเงื่อนไข และ Pre-Order Checklist ที่เปิดหลักฐานรายข้อได้ ตรวจที่ความกว้าง 390 px ด้วยป้ายระดับที่อ่านได้ สีมีข้อความกำกับ และโซนสำคัญไม่บังแกนราคาหรือแท่งล่าสุด เมื่อข้อมูลไม่ครบให้คงหัวข้อ พร้อมสถานะ แหล่ง เวลา และผลต่อการตัดสินใจ WAIT/NO-TRADE ต้องปรากฏเป็นผลการวิเคราะห์ตามปกติ

**RR Gate** · ระบุฐานราคา Entry, SL, TP1 และวิธีรวมต้นทุน สำหรับระดับราคาที่ยังไม่รวมต้นทุน Net RR = (reward − cost) ÷ (risk + cost) เมื่อ spread รวมอยู่ในราคาธุรกรรม Bid/Ask แล้ว ให้คิดเฉพาะต้นทุนที่ยังไม่รวม กรณีต้นทุนยังไม่ครบให้ระบุว่าใช้สมมติฐาน เทียบ net reward:risk กับ 1.1:1 จากค่าก่อนปัดเศษ

**Execution Gate** · ผล RR ผ่านมีผลเฉพาะการคำนวณ RR ต้องมีหลักฐาน M15 setup, M5 ปิดแท่งยืนยันแผนเดียวกัน, structural SL/TP1, ต้นทุน, risk บัญชี และข้อมูลยืนยันตามแผนก่อนให้ผู้ใช้ประเมินการเข้า หากแท่งยังไม่ปิดหรือข้อมูลสำคัญยังรอ ให้ WAIT พร้อมเหตุผล แสดงผลของข้อมูล stale/missing หรือขัดกันที่ gate รายข้อ

## 3. ข้อมูลทดสอบย้อนหลัง

ทวนรายงาน 1 ธันวาคม 2026 ทั้ง Asia, London และ NY ในพื้นที่ส่วนตัวเพื่อทดสอบการเปลี่ยน Phase/Bias และการคง WAIT สำหรับ repo สาธารณะให้ใช้กรณีจำลองที่ติดป้ายชัด เช่น ช่วงลง → ฟื้น → ลงซ้ำ, carry-over ที่ต้องมีเวลาและที่มา และราคาแตะเป้าโดยไม่มี trigger/fill การเทียบค่าอินดิเคเตอร์ใช้ OHLC, TF, พารามิเตอร์และเวลาตัดเดียวกัน

## 4. Audit และ Register

`XAU-MPR-2026-11-v1.1` สรุป PROCESS IMPROVING — TRADING PERFORMANCE INCONCLUSIVE และ Verified Improvements = 0 ขาด Execution Log ตุลาคมและพฤศจิกายน จึงยังคำนวณ Win Rate หรือ Expectancy ของระบบจริงไม่ได้ รอบทวนหลักฐานสิ้นสุด 25 ธันวาคม 2026 เป้า ≥95% ในตารางเป็นข้อเสนอวัดความครบของกระบวนการ ให้รายงานตัวตั้ง ตัวหาร จำนวนตัวอย่าง และจำนวนข้อมูลขาดรายตัวชี้วัด

| มาตรการ | สิ่งที่เก็บ | เป้าตามรายงาน |
| --- | --- | --- |
| IMP-DEC-01 · P0 | Unified Forecast-to-Outcome Register ใช้ Setup ID เดียวตลอดสาย | ความครบของ record ≥95% |
| IMP-DEC-02 · P1 | Primary 1 + Alternative 1 + No-Trade | ความสอดคล้องต่อ session ≥95% |
| IMP-DEC-03 · P1 | Three-Level Bias และทวนเมื่อ Regime เปลี่ยน | บันทึกการทวน ≥95% |
| IMP-DEC-04 · P1 | Entry QC และ Execution Logging | ฟิลด์ครบ ≥95% |
| IMP-DEC-05 · P2 | No-Trade และ Source Integrity | ข้อมูลครอบคลุม ≥95% |

ใช้ `XAU-YYYYMMDD-SESSION-F01`, `-S01`, `-T01`, `ERR-…`, `TD-v2.0` และ `REV-01` ตามชนิดข้อมูล เก็บ Setup ID เชื่อม forecast, revision, decision, trigger, fill, exit, outcome และ evidence โดยเก็บต้นฉบับไว้ก่อนทราบผล

Register ตั้งแต่ MVP ต้องเก็บ identity, source, rule version, เวลา created/trigger/fill/exit และ timezone, session/3-level bias/phase, zone ID/ขอบบนล่าง/status, scenario/ฝั่ง/trigger/invalidation, entry/SL/TP1/gross-net RR, M15/M5 close และ BOS/CHOCH/MSS เมื่อมีหลักฐาน, DXY/SPDR/ATR/RVOL/news, PASS/WAIT/REJECT และเหตุผล (รวมการตัดสินใจ NO-TRADE), fill/exit/lot/spread/commission/slippage, ลำดับเหตุการณ์ TP/SL/invalidation, MFE/MAE/realized R, compliance/error ID/evidence status และ chart snapshot/OHLC ref/broker record ค่าไม่ทราบให้เก็บสถานะขาดหลักฐาน แยกบัญชีจริง, Replay และกรณีจำลอง เก็บหลักฐานตามเวลาสำหรับตรวจทุก Session, สรุปสิ้นวัน และออกรายงาน Weekly/Monthly ตั้งแต่ MVP

KPI ของ Desk ได้แก่ Bias Accuracy, Phase Accuracy, Zone Effectiveness, Scenario Accuracy, Setup Validity, Entry Quality, TP/SL Effectiveness, No-Trade Quality, DXY Confirmation Value, Win Rate, Expectancy, Profit Factor, Max Drawdown, Rule Compliance, Error Recurrence และ Evidence Completeness ทุกตัวต้องมี N, เกณฑ์, หลักฐานและ missing count การไม่เกิด trigger ไม่ใช่ loss และการถึง TP โดยไม่มี fill ไม่ใช่ win

**Checklist แยกตามเวอร์ชัน** · NY Baseline มี UI 10 รายการ Monthly Review v1.1 §11.2 เสนอ 12 รายการสำหรับรอบถัดไป มีทั้งกฎเดิมและข้อเสนอ เช่น เวลาแหล่งข้อมูล/trigger และเหตุผล WAIT/REJECT ด้านล่างเป็น 12 กลุ่มตรวจที่แอปเสนอ ให้เก็บ ID/เวอร์ชันและ mapping แยกกัน แสดง ผ่าน / ไม่ผ่าน / รอหลักฐาน / ไม่เกี่ยวข้อง พร้อมแหล่งและเวลารายข้อ เก็บเหตุผล WAIT/REJECT และใช้หลักฐานรายข้อในการตัดสิน

1. HTF bias และ phase
2. H1/M15 structure และ key levels
3. Scenario, invalidation และสถานะโซน
4. M15 setup ยืนยัน
5. M5 trigger ปิดแท่ง
6. Entry, structural SL และ TP1
7. Net RR และที่ว่างถึง TP1
8. Position size และ daily risk
9. DXY filter และ trigger snapshot
10. ข่าว, ATR และ RVOL
11. ไม่มีการไล่ impulse และอยู่นอก No-Trade zone
12. Setup ID, source time, trigger time, หลักฐาน และเหตุผล WAIT/REJECT เมื่อยังไม่เข้า

**No-Trade reason codes · PROPOSED** · NT01 HTF bias conflict · NT02 consolidation · NT03 M15 ยังไม่ยืนยัน · NT04 M5 ยังไม่ยืนยัน · NT05 RR ไม่พอ · NT06 DXY conflict · NT07 ATR ต่ำ · NT08 RVOL ต่ำ · NT09 ข่าวเสี่ยงสูง · NT10 ไล่ราคา · NT11 ที่ว่างถึง TP1 ไม่พอ · NT12 ถึง daily risk limit · NT13 ข้อมูล stale/missing · NT14 scenario invalidated · NT15 session ปิด · NT16 ผู้เทรดไม่พร้อม

## 5. ข้อมูลที่ปุ่มวิเศษใช้

รายงานต้องแสดง TF, แหล่งข้อมูล, เวลาสังเกต/รับ/มีผล และสถานะ ready / pending / missing ต่ออินดิเคเตอร์ ระบุเมื่อวิเคราะห์จากแท่งราคาอย่างเดียว และแยกแท่งสดจากแท่งปิด ข้อมูลหลาย TF, DXY/SPDR/ข่าว, Daily SR/AMM และต้นทุนแสดงสถานะ missing, stale หรือ unverified ได้โดยเว้นค่าที่ไม่ทราบ

บันทึก snapshot ID/hash, เวลา cutoff, รุ่นโมเดลจริง, prompt/schema/rule version, แหล่ง และผลตรวจราย gate ใน Register เก็บผลโมเดลแยกจากผลตรวจตามกฎ ให้โมเดลใช้ input hash เดียวกันเมื่อเปรียบเทียบ และใช้เฉพาะข้อมูลที่รู้ได้ ณ cutoff ตรวจ forecast เดิม

## 6. ค่าที่อ้างอิงได้และข้อจำกัดของแอป

- **CONFIRMED** · EMA 50 สีส้ม / 100 สีเขียว / 200 สีแดงบน Close, RSI 14 อ้างอิง 30/50/70 และ Stochastic 9,3,3 อ้างอิง 20/80
- **PROPOSED** · ATR 14 (Wilder) และ RVOL 20 (SMA baseline), ต่ำ <0.8, ปกติ 0.8–1.2, สูง 1.2–1.5, expansion ≥1.5 ค่าเหล่านี้เป็นข้อเสนอ การเลือก threshold, ขอบช่วง และแหล่ง volume ต้องผ่าน VERIFY ก่อนใช้ตัดสินใจ
- **VERIFY** · All Indy, EBW External Analyst, EBW Fibo, HERO/FLOW, Market Structure, ATR/RVOL, AMM และราคา broker ที่ใช้ส่งออเดอร์ รายการต้นฉบับและเงื่อนไขตรวจรับอยู่ใน [roadmap](trading-desk-roadmap.md#รายการ-verify-ก่อนเขียนโค้ด)
- **ข้อกำหนดแอป** · ใช้ส่วนตัว ไม่ขาย ไม่รับผู้ใช้นอก ขอบเขตงานไม่มี subscription, marketplace/community และ auto-entry จาก RSI/Stoch ห้ามเพิ่ม multiple TP, M1 auto signal หรือ repainting signal เก็บ footprint/TPO, order book/heatmap, social sentiment และ AI buy/sell ต่อเนื่องไว้นอกงานรอบนี้ ไม่กำหนด MACD, Bollinger หรือ EMA เกินสามเส้นเป็นข้อกำหนดใหม่

ข้อมูลบัญชี, snapshots ส่วนตัว, ลิงก์แหล่งส่วนตัว และประวัติออเดอร์ใช้ภายในพื้นที่ที่ผู้ใช้ควบคุม GitHub Pages สาธารณะใช้เฉพาะข้อมูลที่เผยแพร่ได้หรือชุดจำลอง การส่งคำสั่งซื้อขายอยู่นอกขอบเขต

## 7. ประวัติเวอร์ชัน

| Snapshot | Rule Version | สถานะและหลักฐาน |
| --- | --- | --- |
| 2026-12-02 ICT | TD-v2.0 | ตรวจเทียบ NY Baseline กับ Monthly Review v1.1 เพิ่มเกณฑ์รับรายงาน, สถานะข้อมูล, RR/Execution และการตรวจย้อนหลัง |

ใช้ TD-v2.0.x กับบั๊กหรือการแสดงผล, TD-v2.1 กับการปรับจาก Weekly Audit และ TD-v3.0 เมื่อเปลี่ยน methodology บันทึกวัน สิ่งที่เปลี่ยน เหตุผล หลักฐานและเวอร์ชันเดิมทุกครั้ง รักษา forecast และ snapshot ที่อ้างอิงเวอร์ชันก่อนหน้า
