import { describe, expect, it } from 'vitest';
import { buildLeaveUrl, checksum, decodeForm, encodeForm, encodeReturn as encode, LINK_PREFIX, nameTag, parseReturns } from '../src/domain/leaveCode';
import type { LeaveForm, LeaveRequest } from '../src/domain/types';

const form: LeaveForm = {
  v: 1, ym: '2027-01', deadline: '2026-12-28', closed: [1, 3, 10, 17, 24, 31], holidays: [{ d: 1, name: '開國紀念日' }],
  dayHours: 6.8, maxStreak: 5, weekStart: 1,
  staff: [{ id: 'a1', name: '助理 A', role: 'assistant', offTotal: 11, carryStreak: 2 }, { id: 'r1', name: '林小𠮷', role: 'reception', offTotal: 11, carryStreak: 0 }],
};
const req = (over: Partial<LeaveRequest> = {}): LeaveRequest => ({
  staffId: 'a1', ym: '2027-01', days: { '2027-01-05': 'off', '2027-01-31': 'off', '2027-01-20': 'annual' },
  note: '20 號要回診', submittedAt: '2026-12-22T06:00:00.000Z', ...over,
});

const encodeReturn = (r: LeaveRequest, name = '助理 A') => encode(r, name);

describe('排休連結', () => {
  it('來回編碼後內容不變，罕用字也不會壞', () => expect(decodeForm(encodeForm(form))).toEqual(form));
  it('內容放在 # 後面，網址主機部分不含任何姓名', () => {
    const url = buildLeaveUrl('https://example.com/s/#/roster', form);
    expect(url.startsWith('https://example.com/s/' + LINK_PREFIX)).toBe(true);
    expect(new URL(url).pathname + new URL(url).search).toBe('/s/');
  });
  it('11 人的連結長度在 LINE 可用範圍內', () => {
    const staff = Array.from({ length: 11 }, (_, i) => ({ ...form.staff[0]!, id: `a${i}`, name: '王小明明' }));
    expect(buildLeaveUrl('https://example.github.io/clinic-scheduler/', { ...form, staff }).length).toBeLessThan(1000);
  });
  it.each(['', 'abc', 'e30', btoa('[1,"2027-13",null,[],[],[],1,5,1]'), btoa('[1,"2027-01",null,[["<b>","x",1,5,0]],[],[],1,5,1]'),
    btoa('[1,"2027-01",null,[["a1","x","length",5,0]],[],[],1,5,1]'), btoa('[1,"2027-01","2027-99-99",[["a1","x",1,5,0]],[],[],1,5,1]'), btoa('[1,"2027-01",null,[["a1","x",1,5,0],["a1","y",1,5,0]],[],[],1,5,1]')])(
    '壞掉或被改過的連結回傳 null：%s', (code) => expect(decodeForm(code)).toBeNull());
});

describe('回傳碼', () => {
  it('來回後日期、假別、備註都一致', () => expect(parseReturns(encodeReturn(req())).requests).toEqual([req()]));
  it('從整段 LINE 對話抓出多人，夾雜的聊天文字不影響', () => {
    const text = `14:02 小美\t【排休回傳】2027年1月\n${encodeReturn(req())}\n14:05 阿姨\t收到～\n14:09\t${encodeReturn(req({ staffId: 'r1' }))}。`;
    expect(parseReturns(text).requests.map((r) => r.staffId)).toEqual(['a1', 'r1']);
  });
  it('同一人傳兩次，取時間較新的，與貼上順序無關', () => {
    const newer = req({ days: { '2027-01-06': 'off' }, submittedAt: '2026-12-23T06:00:00.000Z' });
    expect(parseReturns(encodeReturn(newer) + ' ' + encodeReturn(req())).requests).toEqual([newer]);
  });
  it('漏字的代碼算成壞掉，不會產生錯誤排休', () => {
    const code = encodeReturn(req());
    expect(parseReturns(code.slice(0, -4))).toEqual({ requests: [], tags: [], broken: 1, brokenNames: [] });
  });
  it('壞掉的那筆，從前面的訊息說出是誰的，不會認到別人頭上', () => {
    const msg = (name: string, code: string) => `【排休回傳】2027 年 1 月\n${name}\n排休 2 天：1/5、1/31\n\n${code}\n（上面這行是系統代碼，請不要改）\n`;
    const good = encodeReturn(req()), cut = good.slice(0, -4);
    expect(parseReturns(msg('助理 A', good) + msg('小安', cut)).brokenNames).toEqual(['小安']);
    expect(parseReturns(msg('助理 A', good) + cut).brokenNames).toEqual([]);
  });
  it('帶著姓名指紋：名字改過或連結被動過，讀取端看得出來', () => {
    const { tags } = parseReturns(encodeReturn(req(), '助理 E'));
    expect(tags[0]).toBe(nameTag('助理 E'));
    expect(tags[0]).not.toBe(nameTag('櫃檯 A'));
  });
  it('時間欄被改成離譜的值：只有那一筆算壞掉，其他人照常收', () => {
    const good = encodeReturn(req()), p = good.split('.');
    for (const ts of ['zzzzzzzzz', '0', '-1']) {
      p[6] = ts;
      const body = p.slice(1, 8).join('.'), forged = `SR1.${body}.${checksum(body)}`;
      const out = parseReturns(`${good}\n${forged}`);
      expect([out.requests.length, out.broken]).toEqual([1, 1]);
    }
  });
  it('31 號（最高位元）不會變成負數或遺失', () =>
    expect(parseReturns(encodeReturn(req({ days: { '2027-01-31': 'off' } }))).requests[0]!.days).toEqual({ '2027-01-31': 'off' }));
  it('二月不會解出 29 號以後的日期', () => {
    const code = encodeReturn(req({ ym: '2027-02', days: { '2027-02-28': 'off', '2027-02-30': 'off' } }));
    expect(Object.keys(parseReturns(code).requests[0]!.days)).toEqual(['2027-02-28']);
  });
});
