import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import WhatsAppCenter from './WhatsAppCenter';
import WhatsAppNotificationModal from '../components/WhatsAppNotificationModal';
import * as AuthContext from '../contexts/AuthContext';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn()
}));

const mockDashboardData = {
  stats: {
    total: 2,
    DRAFT: 0,
    PREPARED: 1,
    WHATSAPP_OPENED: 1,
    MANUALLY_CONFIRMED: 0,
    CANCELLED: 0,
    membersTotal: 2,
    membersWithPhone: 1,
    membersMissingPhoneCount: 1
  },
  members: [
    { userId: 'user_soundar', name: 'Soundar M', role: 'ADMIN', isActive: true, whatsappPhone: '+919876543210', hasPhone: true },
    { userId: 'user_sanjay', name: 'Sanjay K', role: 'MEMBER', isActive: true, whatsappPhone: null, hasPhone: false }
  ],
  groupSettings: {
    householdId: 1,
    groupName: 'Shared House Mess',
    groupLink: 'https://chat.whatsapp.com/TestGroup123',
    isConfigured: true
  },
  templates: [
    {
      id: 1,
      notificationType: 'PAYMENT_RECEIVED',
      name: 'Payment Received',
      titleTemplate: 'Mess Payment Received',
      bodyTemplate: 'Hello {member_name},\n\nYour mess payment of ₹{amount} has been received.',
      defaultRecipientMode: 'INDIVIDUAL'
    },
    {
      id: 2,
      notificationType: 'CUSTOM_ANNOUNCEMENT',
      name: 'Custom Announcement',
      titleTemplate: 'Household Announcement',
      bodyTemplate: 'Hello everyone,\n\n{message}',
      defaultRecipientMode: 'GROUP'
    }
  ],
  recentNotifications: [
    {
      id: 101,
      notificationType: 'PAYMENT_RECEIVED',
      title: 'Mess Payment Received',
      messageContent: 'Hello Soundar M,\n\nYour mess payment of ₹1300.00 has been received.',
      relatedEntityType: 'payment',
      relatedEntityId: '5',
      recipientMode: 'INDIVIDUAL',
      includeGroup: false,
      selectedRecipients: [{ userId: 'user_soundar', name: 'Soundar M', hasPhone: true }],
      status: 'PREPARED',
      whatsappOpenCount: 0,
      createdAt: '2026-10-15T10:00:00Z',
      createdByName: 'Soundar M',
      actions: {
        individualActions: [
          {
            userId: 'user_soundar',
            name: 'Soundar M',
            hasPhone: true,
            phone: '+919876543210',
            waUrl: 'https://wa.me/919876543210?text=Hello%20Soundar'
          }
        ],
        groupAction: null
      }
    }
  ],
  sources: {
    payments: [
      { id: 5, userId: 'user_soundar', memberName: 'Soundar M', amountRupees: '1300.00', paymentDate: '15 Oct 2026', billingMonth: '2026-10' }
    ],
    messUnavailability: [],
    leaves: []
  }
};

describe('WhatsAppCenter Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    window.open = vi.fn();
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined)
      }
    });
  });

  it('denies access to non-admin members without fetching admin endpoints', () => {
    AuthContext.useAuth.mockReturnValue({
      user: { id: 'user_sanjay', name: 'Sanjay K', role: 'MEMBER' },
      checkAuth: vi.fn()
    });

    render(
      <MemoryRouter>
        <WhatsAppCenter />
      </MemoryRouter>
    );

    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(screen.getByText(/Only household administrators/i)).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('renders dashboard, unresolved placeholder warning, and creates notification with Click-to-Chat launch', async () => {
    AuthContext.useAuth.mockReturnValue({
      user: { id: 'user_soundar', name: 'Soundar M', role: 'ADMIN' },
      checkAuth: vi.fn()
    });

    global.fetch.mockImplementation((url, opts) => {
      if (url.includes('/api/v1/whatsapp/dashboard')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => mockDashboardData });
      }
      if (url.includes('/api/v1/whatsapp/compose')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            draft: {
              notificationType: 'PAYMENT_RECEIVED',
              title: 'Mess Payment Received',
              messageContent: 'Hello Soundar M,\n\nYour mess payment of ₹1300.00 has been received.',
              unresolvedPlaceholders: [],
              relatedEntityType: 'payment',
              relatedEntityId: '5',
              defaultRecipientMode: 'INDIVIDUAL',
              defaultIncludeGroup: false,
              defaultRecipientUserIds: ['user_soundar']
            }
          })
        });
      }
      if (url.includes('/api/v1/whatsapp/notifications') && opts?.method === 'POST' && !url.includes('/open')) {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            notification: mockDashboardData.recentNotifications[0]
          })
        });
      }
      if (url.includes('/open')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            notification: {
              ...mockDashboardData.recentNotifications[0],
              status: 'WHATSAPP_OPENED',
              whatsappOpenCount: 1
            }
          })
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });

    render(
      <MemoryRouter>
        <WhatsAppCenter />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/WhatsApp Notification Center/i)).toBeInTheDocument();
    });

    // Missing phone warning visible
    expect(screen.getByText(/1 active member\(s\)/i)).toBeInTheDocument();
    // Unresolved placeholders warning on initial template before loading payment
    expect(screen.getByText(/Unresolved placeholders:/i)).toBeInTheDocument();

    // Load recorded payment #5
    fireEvent.change(screen.getByLabelText(/Load from Recorded Payment/i), { target: { value: '5' } });
    await waitFor(() => {
      expect(screen.getByDisplayValue(/Your mess payment of ₹1300.00/i)).toBeInTheDocument();
    });

    // Prepare & Save Notification
    fireEvent.click(screen.getByRole('button', { name: /Prepare & Save Notification/i }));
    await waitFor(() => {
      expect(screen.getByText(/Launch WhatsApp \(#101\)/i)).toBeInTheDocument();
    });

    // Click Open WhatsApp Chat
    fireEvent.click(screen.getByRole('button', { name: /Open WhatsApp Chat/i }));
    expect(window.open).toHaveBeenCalledWith(
      'https://wa.me/919876543210?text=Hello%20Soundar',
      '_blank',
      'noopener,noreferrer'
    );
  });

  it('supports switching tabs for Notification History, Phone Numbers, and Templates', async () => {
    AuthContext.useAuth.mockReturnValue({
      user: { id: 'user_soundar', name: 'Soundar M', role: 'ADMIN' },
      checkAuth: vi.fn()
    });

    global.fetch.mockImplementation((url) => {
      if (url.includes('/api/v1/whatsapp/dashboard')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => mockDashboardData });
      }
      if (url.includes('/api/v1/whatsapp/notifications')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ notifications: mockDashboardData.recentNotifications }) });
      }
      if (url.includes('/api/v1/whatsapp/members/user_sanjay/phone')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ member: { userId: 'user_sanjay', name: 'Sanjay K', whatsappPhone: '+919876501234', hasPhone: true } })
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });

    render(
      <MemoryRouter>
        <WhatsAppCenter />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Notification History/i })).toBeInTheDocument();
    });

    // Switch to History tab
    fireEvent.click(screen.getByRole('tab', { name: /Notification History/i }));
    expect(screen.getByText(/Notification History \(PostgreSQL\)/i)).toBeInTheDocument();
    expect(screen.getByText(/#101/i)).toBeInTheDocument();

    // Switch to Phone Numbers & Group tab
    fireEvent.click(screen.getByRole('tab', { name: /Phone Numbers & Group/i }));
    expect(screen.getByText(/Common WhatsApp Group Configuration/i)).toBeInTheDocument();
    expect(screen.getByText('Missing Number')).toBeInTheDocument();

    const sanjayInput = screen.getByLabelText(/WhatsApp number for Sanjay K/i);
    fireEvent.change(sanjayInput, { target: { value: '9876501234' } });
    const saveButtons = screen.getAllByRole('button', { name: /^Save$/i });
    fireEvent.click(saveButtons[1]);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/whatsapp/members/user_sanjay/phone',
        expect.objectContaining({ method: 'PATCH' })
      );
    });

    // Switch to Templates tab
    fireEvent.click(screen.getByRole('tab', { name: /Message Templates/i }));
    expect(screen.getAllByRole('button', { name: /Save Template/i }).length).toBeGreaterThan(0);
  });

  it('preserves active history filters after confirming a notification inside the modal', async () => {
    AuthContext.useAuth.mockReturnValue({
      user: { id: 'user_soundar', name: 'Soundar M', role: 'ADMIN' },
      checkAuth: vi.fn()
    });

    const filteredAnnouncement = {
      id: 305,
      notificationType: 'CUSTOM_ANNOUNCEMENT',
      title: 'Water Tank Notice',
      messageContent: 'Motor off at 9 PM.',
      recipientMode: 'GROUP',
      includeGroup: true,
      selectedRecipients: [],
      status: 'PREPARED',
      whatsappOpenCount: 0,
      createdAt: '2026-10-15T10:00:00Z',
      createdByName: 'Soundar M',
      actions: {
        groupAction: {
          enabled: true,
          configured: true,
          groupName: 'Shared House Mess',
          groupLink: 'https://chat.whatsapp.com/TestGroup123',
          copyText: 'Motor off at 9 PM.'
        },
        individualActions: []
      }
    };

    let confirmed = false;
    global.fetch.mockImplementation((url) => {
      if (url.includes('/api/v1/whatsapp/dashboard')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => mockDashboardData });
      }
      if (url.includes('/api/v1/whatsapp/notifications?type=CUSTOM_ANNOUNCEMENT')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            notifications: [
              { ...filteredAnnouncement, status: confirmed ? 'MANUALLY_CONFIRMED' : 'PREPARED' }
            ]
          })
        });
      }
      if (url.includes('/api/v1/whatsapp/notifications/305/confirm')) {
        confirmed = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            notification: { ...filteredAnnouncement, status: 'MANUALLY_CONFIRMED' }
          })
        });
      }
      if (url.includes('/api/v1/whatsapp/members')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ members: mockDashboardData.members }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });

    render(
      <MemoryRouter>
        <WhatsAppCenter />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Notification History/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Notification History/i }));

    // Apply type filter CUSTOM_ANNOUNCEMENT
    const typeSelect = screen.getByDisplayValue('All Types');
    fireEvent.change(typeSelect, { target: { value: 'CUSTOM_ANNOUNCEMENT' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply Filters/i }));

    await waitFor(() => {
      expect(screen.getByText(/Motor off at 9 PM\./i)).toBeInTheDocument();
    });

    // Open modal and confirm
    fireEvent.click(screen.getByRole('button', { name: /View \/ Open WhatsApp/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Mark Manually Confirmed/i }));

    await waitFor(() => {
      const filteredCalls = global.fetch.mock.calls.filter(([u]) =>
        String(u).includes('/api/v1/whatsapp/notifications?type=CUSTOM_ANNOUNCEMENT')
      );
      expect(filteredCalls.length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText(/Motor off at 9 PM\./i).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText(/#101/i)).not.toBeInTheDocument();
    });
  });
});

describe('WhatsAppNotificationModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn().mockImplementation((url) => {
      if (url.includes('/api/v1/whatsapp/members')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ members: mockDashboardData.members }) });
      }
      if (url.includes('/confirm')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            notification: {
              id: 201,
              notificationType: 'MESS_UNAVAILABLE',
              title: 'Mess Unavailability Notice',
              messageContent: 'Mess unavailable on 20 Oct 2026.',
              recipientMode: 'GROUP',
              includeGroup: true,
              selectedRecipients: [],
              status: 'MANUALLY_CONFIRMED',
              whatsappOpenCount: 1,
              actions: {
                groupAction: {
                  enabled: true,
                  configured: true,
                  groupName: 'Shared House Mess',
                  groupLink: 'https://chat.whatsapp.com/TestGroup123',
                  copyText: 'Mess unavailable on 20 Oct 2026.'
                },
                individualActions: []
              }
            }
          })
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) }
    });
  });

  it('copies group message, warns on unresolved placeholders, and marks manually confirmed', async () => {
    const onUpdated = vi.fn();
    const modalNotif = {
      id: 201,
      notificationType: 'MESS_UNAVAILABLE',
      title: 'Mess Unavailability Notice',
      messageContent: 'Mess unavailable on 20 Oct 2026. Reason: {reason}',
      recipientMode: 'GROUP',
      includeGroup: true,
      selectedRecipients: [],
      status: 'PREPARED',
      whatsappOpenCount: 0,
      actions: {
        groupAction: {
          enabled: true,
          configured: true,
          groupName: 'Shared House Mess',
          groupLink: 'https://chat.whatsapp.com/TestGroup123',
          copyText: 'Mess unavailable on 20 Oct 2026. Reason: {reason}'
        },
        individualActions: []
      }
    };

    render(
      <MemoryRouter>
        <WhatsAppNotificationModal notification={modalNotif} onClose={vi.fn()} onUpdated={onUpdated} />
      </MemoryRouter>
    );

    expect(screen.getByText(/Unresolved placeholders detected/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Copy Message/i }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Mess unavailable on 20 Oct 2026. Reason: {reason}');
    });

    fireEvent.click(screen.getByRole('button', { name: /Mark Manually Confirmed/i }));
    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ status: 'MANUALLY_CONFIRMED' }));
    });
  });

  it('regenerates WhatsApp Click-to-Chat URL immediately on unsaved message and recipient edits', async () => {
    window.open = vi.fn();
    const membersWithPhones = [
      { userId: 'user_soundar', name: 'Soundar M', role: 'ADMIN', isActive: true, whatsappPhone: '+919876543210', hasPhone: true },
      { userId: 'user_sanjay', name: 'Sanjay K', role: 'MEMBER', isActive: true, whatsappPhone: '+919876501234', hasPhone: true }
    ];

    const initialNotif = {
      id: 202,
      notificationType: 'PAYMENT_RECEIVED',
      title: 'Mess Payment Received',
      messageContent: 'Old message text',
      recipientMode: 'INDIVIDUAL',
      includeGroup: false,
      selectedRecipients: [{ userId: 'user_soundar', name: 'Soundar M', hasPhone: true }],
      status: 'PREPARED',
      whatsappOpenCount: 0,
      actions: {
        groupAction: null,
        individualActions: [
          {
            userId: 'user_soundar',
            name: 'Soundar M',
            hasPhone: true,
            phone: '+919876543210',
            waUrl: 'https://wa.me/919876543210?text=Old%20message%20text'
          }
        ]
      }
    };

    const updatedNotif = {
      ...initialNotif,
      messageContent: 'Updated custom message',
      selectedRecipients: [{ userId: 'user_sanjay', name: 'Sanjay K', hasPhone: true }]
    };

    global.fetch = vi.fn().mockImplementation((url, opts) => {
      if (url.includes('/api/v1/whatsapp/members')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ members: membersWithPhones }) });
      }
      if (url.endsWith('/api/v1/whatsapp/notifications/202') && opts?.method === 'PATCH') {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ notification: updatedNotif }) });
      }
      if (url.endsWith('/api/v1/whatsapp/notifications/202/open')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ notification: { ...updatedNotif, status: 'WHATSAPP_OPENED', whatsappOpenCount: 1 } })
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });

    render(
      <MemoryRouter>
        <WhatsAppNotificationModal notification={initialNotif} onClose={vi.fn()} onUpdated={vi.fn()} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Sanjay K')).toBeInTheDocument();
    });

    // Edit message and switch recipient to Sanjay K without clicking Save first
    fireEvent.change(screen.getByLabelText(/Message Content/i), { target: { value: 'Updated custom message' } });
    fireEvent.click(screen.getByLabelText(/Sanjay K/i));

    expect(screen.getByTestId('unsaved-changes-banner')).toBeInTheDocument();

    // Open WhatsApp Chat must use Sanjay's phone (+919876501234) and the newly edited text!
    fireEvent.click(screen.getByRole('button', { name: /Open WhatsApp Chat/i }));

    expect(window.open).toHaveBeenCalledWith(
      'https://wa.me/919876501234?text=Updated%20custom%20message',
      '_blank',
      'noopener,noreferrer'
    );

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/whatsapp/notifications/202',
        expect.objectContaining({ method: 'PATCH' })
      );
    });
  });

  it('displays bulk leave notification switcher and lets admin review each member notification', async () => {
    const bulkList = [
      {
        id: 301,
        notificationType: 'LEAVE_CREATED',
        title: 'Mess Leave Recorded',
        messageContent: 'Hello Soundar M, leave recorded.',
        recipientMode: 'INDIVIDUAL',
        includeGroup: false,
        selectedRecipients: [{ userId: 'user_soundar', name: 'Soundar M', hasPhone: true }],
        status: 'PREPARED',
        actions: { groupAction: null, individualActions: [{ userId: 'user_soundar', name: 'Soundar M', hasPhone: true, phone: '+919876543210', waUrl: 'https://wa.me/919876543210?text=Hi' }] }
      },
      {
        id: 302,
        notificationType: 'LEAVE_CREATED',
        title: 'Mess Leave Recorded',
        messageContent: 'Hello Sanjay K, leave recorded.',
        recipientMode: 'INDIVIDUAL',
        includeGroup: false,
        selectedRecipients: [{ userId: 'user_sanjay', name: 'Sanjay K', hasPhone: false }],
        status: 'PREPARED',
        actions: { groupAction: null, individualActions: [{ userId: 'user_sanjay', name: 'Sanjay K', hasPhone: false, warning: 'WhatsApp number not configured for Sanjay K.' }] }
      }
    ];

    render(
      <MemoryRouter>
        <WhatsAppNotificationModal notificationsList={bulkList} onClose={vi.fn()} onUpdated={vi.fn()} />
      </MemoryRouter>
    );

    expect(screen.getByTestId('bulk-notification-switcher')).toBeInTheDocument();
    expect(screen.getByText(/Multiple Prepared Notifications \(1 of 2\)/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue(/Hello Soundar M, leave recorded\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Next/i }));

    await waitFor(() => {
      expect(screen.getByText(/Multiple Prepared Notifications \(2 of 2\)/i)).toBeInTheDocument();
      expect(screen.getByDisplayValue(/Hello Sanjay K, leave recorded\./i)).toBeInTheDocument();
    });
  });
});
