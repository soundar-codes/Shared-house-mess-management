import { describe, it, expect } from 'vitest';
import { buildClientClickToChatUrl, buildWhatsAppShareUrl, buildSmsDraftUrl, deduplicateSmsMembers } from './whatsappClientUtils';
import { shiftKolkataDate, getMonthStartKolkata } from './foodRules';

describe('WhatsApp & SMS Multilingual URL Encoding + IST Date Helpers', () => {
  it('encodes Tamil, English, emojis, amounts, and newlines cleanly into wa.me URL without using group invite URLs', () => {
    const msg = 'வணக்கம்! Mess Bill 🍛\nAmount: ₹1,450.50\nThank you ✅';
    const url = buildClientClickToChatUrl('9876543210', msg);
    expect(url).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(url).not.toContain('chat.whatsapp.com');
    const decoded = decodeURIComponent(url.split('?text=')[1]);
    expect(decoded).toBe(msg);
  });

  it('encodes group share message directly into wa.me/?text= instead of opening group invite URL', () => {
    const msg = 'வணக்கம் அனைவருக்கும்!\nToday Menu: Idli & Sambar 🍛';
    const url = buildWhatsAppShareUrl(msg);
    expect(url).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(url).not.toContain('chat.whatsapp.com');
    expect(decodeURIComponent(url.split('?text=')[1])).toBe(msg);
  });

  it('encodes Tamil, English, emojis, amounts, and newlines cleanly into sms: URI', () => {
    const msg = 'வணக்கம்! Food Reminder 🍽️\nBalance: ₹250.00';
    const url = buildSmsDraftUrl('+91 98765 43210', msg);
    expect(url).toMatch(/^sms:\+919876543210\?body=/);
    const decoded = decodeURIComponent(url.split('?body=')[1]);
    expect(decoded).toBe(msg);
  });

  it('shifts IST dates and computes month start accurately', () => {
    expect(shiftKolkataDate('2026-12-28', -13)).toBe('2026-12-15');
    expect(shiftKolkataDate('2026-12-28', 1)).toBe('2026-12-29');
    expect(getMonthStartKolkata('2026-12-28')).toBe('2026-12-01');
  });

  it('deduplicates normalized phone numbers and excludes opted-out or inactive members for SMS drafts', () => {
    const result = deduplicateSmsMembers([
      { userId: 'u1', name: 'Soundar', isActive: true, smsOptedOut: false, whatsappPhone: '9876543210' },
      { userId: 'u2', name: 'Duplicate', isActive: true, smsOptedOut: false, whatsappPhone: '+91 98765 43210' },
      { userId: 'u3', name: 'OptedOut', isActive: true, smsOptedOut: true, whatsappPhone: '9876543211' },
      { userId: 'u4', name: 'Inactive', isActive: false, smsOptedOut: false, whatsappPhone: '9876543212' },
      { userId: 'u5', name: 'Sanjay', isActive: true, smsOptedOut: false, whatsappPhone: '9876543213' }
    ]);
    expect(result.map(m => m.userId)).toEqual(['u1', 'u5']);
  });
});
