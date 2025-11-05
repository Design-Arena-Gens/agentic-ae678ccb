'use client';
import { useEffect, useMemo, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';

// Data models
export type Participant = { id: string; name: string };
export type ExpenseSplitType = 'equal' | 'custom';
export type Expense = {
  id: string;
  description: string;
  amountCents: number; // stored in cents to avoid float errors
  dateISO: string;
  payerId: string;
  participantIds: string[]; // participants involved in this expense
  splitType: ExpenseSplitType;
  customCentsByParticipant?: Record<string, number>; // if custom
};
export type Trip = {
  id: string;
  name: string;
  currency: string;
  participants: Participant[];
  expenses: Expense[];
};

const STORAGE_KEY = 'trip-expense-agent/v1';

function formatCents(amountCents: number, currency: string) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amountCents / 100);
}

function parseAmountToCents(input: string): number {
  const normalized = input.replace(/[^0-9.\-]/g, '');
  const value = Number.parseFloat(normalized);
  if (Number.isNaN(value)) return 0;
  return Math.round(value * 100);
}

function usePersistentTrip(): [Trip, (t: Trip) => void, () => void] {
  const [trip, setTrip] = useState<Trip>(() => {
    if (typeof window === 'undefined') {
      return { id: uuidv4(), name: 'My Trip', currency: 'USD', participants: [], expenses: [] };
    }
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { id: uuidv4(), name: 'My Trip', currency: 'USD', participants: [], expenses: [] };
      const parsed = JSON.parse(raw) as Trip;
      return parsed;
    } catch {
      return { id: uuidv4(), name: 'My Trip', currency: 'USD', participants: [], expenses: [] };
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trip));
    } catch {
      // ignore
    }
  }, [trip]);

  const reset = () => {
    const fresh: Trip = { id: uuidv4(), name: 'My Trip', currency: 'USD', participants: [], expenses: [] };
    setTrip(fresh);
  };

  return [trip, setTrip, reset];
}

function computeBalances(trip: Trip): Record<string, number> {
  const balanceByParticipant: Record<string, number> = {};
  for (const p of trip.participants) balanceByParticipant[p.id] = 0;

  for (const expense of trip.expenses) {
    const { amountCents, payerId, participantIds, splitType, customCentsByParticipant } = expense;
    let shareByParticipant: Record<string, number> = {};

    if (splitType === 'equal') {
      const count = participantIds.length || 1;
      const baseShare = Math.floor(amountCents / count);
      const remainder = amountCents - baseShare * count;
      participantIds.forEach((pid, idx) => {
        shareByParticipant[pid] = baseShare + (idx < remainder ? 1 : 0);
      });
    } else {
      shareByParticipant = { ...customCentsByParticipant } as Record<string, number>;
    }

    // Crediting payer
    balanceByParticipant[payerId] += amountCents;
    // Debiting each participant's share
    for (const pid of participantIds) {
      const share = shareByParticipant[pid] || 0;
      balanceByParticipant[pid] -= share;
    }
  }
  return balanceByParticipant;
}

function computeSettlements(trip: Trip) {
  const balances = computeBalances(trip);
  const debtors: { id: string; amount: number }[] = [];
  const creditors: { id: string; amount: number }[] = [];
  for (const [id, amount] of Object.entries(balances)) {
    if (amount < 0) debtors.push({ id, amount: -amount });
    else if (amount > 0) creditors.push({ id, amount });
  }

  debtors.sort((a, b) => b.amount - a.amount);
  creditors.sort((a, b) => b.amount - a.amount);

  const transfers: { fromId: string; toId: string; amountCents: number }[] = [];
  let i = 0,
    j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amount, creditors[j].amount);
    if (pay > 0) transfers.push({ fromId: debtors[i].id, toId: creditors[j].id, amountCents: pay });
    debtors[i].amount -= pay;
    creditors[j].amount -= pay;
    if (debtors[i].amount === 0) i++;
    if (creditors[j].amount === 0) j++;
  }
  return { balances, transfers };
}

export default function Page() {
  const [trip, setTrip, resetTrip] = usePersistentTrip();

  const [newParticipantName, setNewParticipantName] = useState('');
  const [currency, setCurrency] = useState(trip.currency);

  useEffect(() => {
    setCurrency(trip.currency);
  }, [trip.currency]);

  const addParticipant = () => {
    if (!newParticipantName.trim()) return;
    const participant: Participant = { id: uuidv4(), name: newParticipantName.trim() };
    setTrip({ ...trip, participants: [...trip.participants, participant] });
    setNewParticipantName('');
  };

  const removeParticipant = (id: string) => {
    const nextParticipants = trip.participants.filter((p) => p.id !== id);
    const nextExpenses = trip.expenses
      .map((e) => ({
        ...e,
        participantIds: e.participantIds.filter((pid) => pid !== id),
        customCentsByParticipant: e.customCentsByParticipant
          ? Object.fromEntries(
              Object.entries(e.customCentsByParticipant).filter(([pid]) => pid !== id)
            )
          : undefined,
      }))
      .filter((e) => e.participantIds.length > 0);
    setTrip({ ...trip, participants: nextParticipants, expenses: nextExpenses });
  };

  const renameParticipant = (id: string, name: string) => {
    setTrip({
      ...trip,
      participants: trip.participants.map((p) => (p.id === id ? { ...p, name } : p)),
    });
  };

  // Expense form state
  const [description, setDescription] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [payerId, setPayerId] = useState('');
  const [participantSelection, setParticipantSelection] = useState<Record<string, boolean>>({});
  const [splitType, setSplitType] = useState<ExpenseSplitType>('equal');
  const [customSharesInput, setCustomSharesInput] = useState<Record<string, string>>({});

  useEffect(() => {
    const defaultPayer = trip.participants[0]?.id ?? '';
    setPayerId((prev) => prev || defaultPayer);
    const initSel: Record<string, boolean> = {};
    for (const p of trip.participants) initSel[p.id] = true;
    setParticipantSelection((prev) => ({ ...initSel, ...prev }));
  }, [trip.participants]);

  const involvedIds = useMemo(
    () => trip.participants.filter((p) => participantSelection[p.id]).map((p) => p.id),
    [trip.participants, participantSelection]
  );

  const addExpense = () => {
    const amountCents = parseAmountToCents(amountInput);
    if (!description.trim() || amountCents <= 0 || !payerId || involvedIds.length === 0) return;

    let customCentsByParticipant: Record<string, number> | undefined;
    if (splitType === 'custom') {
      customCentsByParticipant = {};
      let total = 0;
      for (const pid of involvedIds) {
        const cents = parseAmountToCents(customSharesInput[pid] || '0');
        customCentsByParticipant[pid] = cents;
        total += cents;
      }
      if (total !== amountCents) {
        alert('Custom split must sum exactly to total amount.');
        return;
      }
    }

    const expense: Expense = {
      id: uuidv4(),
      description: description.trim(),
      amountCents,
      dateISO: new Date().toISOString(),
      payerId,
      participantIds: involvedIds,
      splitType,
      customCentsByParticipant,
    };

    setTrip({ ...trip, expenses: [expense, ...trip.expenses] });
    setDescription('');
    setAmountInput('');
    setSplitType('equal');
    setCustomSharesInput({});
  };

  const removeExpense = (id: string) => {
    setTrip({ ...trip, expenses: trip.expenses.filter((e) => e.id !== id) });
  };

  const { balances, transfers } = useMemo(() => computeSettlements(trip), [trip]);

  return (
    <div className="container py-8 space-y-8">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded bg-blue-600 text-white flex items-center justify-center font-bold">TA</div>
          <div>
            <input
              className="text-xl font-semibold bg-transparent outline-none border-b border-transparent focus:border-blue-500"
              value={trip.name}
              onChange={(e) => setTrip({ ...trip, name: e.target.value })}
            />
            <div className="text-sm text-gray-500">Trip ID: {trip.id.slice(0, 8)}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="input w-auto"
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              setTrip({ ...trip, currency: e.target.value });
            }}
          >
            {['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'INR'].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => resetTrip()}>New Trip</button>
          <ExportButton trip={trip} />
          <ImportButton onImport={(t) => setTrip(t)} />
        </div>
      </header>

      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="md:col-span-1 space-y-4">
          <div className="card p-4">
            <h2 className="text-lg font-semibold mb-3">Participants</h2>
            <div className="flex gap-2 mb-3">
              <input
                className="input"
                placeholder="Add participant name"
                value={newParticipantName}
                onChange={(e) => setNewParticipantName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addParticipant()}
              />
              <button className="btn" onClick={addParticipant} disabled={!newParticipantName.trim()}>
                Add
              </button>
            </div>
            <ul className="space-y-2">
              {trip.participants.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2">
                  <input
                    className="input"
                    value={p.name}
                    onChange={(e) => renameParticipant(p.id, e.target.value)}
                  />
                  <button
                    onClick={() => removeParticipant(p.id)}
                    className="px-2 py-1 text-sm text-red-600 hover:underline"
                  >
                    Remove
                  </button>
                </li>
              ))}
              {trip.participants.length === 0 && (
                <div className="text-sm text-gray-500">Add participants to get started.</div>
              )}
            </ul>
          </div>

          <div className="card p-4">
            <h2 className="text-lg font-semibold mb-3">Balances</h2>
            <ul className="space-y-2">
              {trip.participants.map((p) => (
                <li key={p.id} className="flex items-center justify-between">
                  <span>{p.name}</span>
                  <span className={
                    balances[p.id] > 0
                      ? 'text-green-700'
                      : balances[p.id] < 0
                      ? 'text-red-700'
                      : 'text-gray-600'
                  }>
                    {formatCents(balances[p.id] || 0, trip.currency)}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="card p-4">
            <h2 className="text-lg font-semibold mb-3">Suggested Settlements</h2>
            <ul className="space-y-2">
              {transfers.length === 0 && (
                <div className="text-sm text-gray-500">All settled up. ??</div>
              )}
              {transfers.map((t, idx) => {
                const from = trip.participants.find((p) => p.id === t.fromId)?.name || 'Unknown';
                const to = trip.participants.find((p) => p.id === t.toId)?.name || 'Unknown';
                return (
                  <li key={idx} className="flex items-center justify-between">
                    <span>
                      {from} ? {to}
                    </span>
                    <span className="font-medium">{formatCents(t.amountCents, trip.currency)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        <div className="md:col-span-2 space-y-4">
          <div className="card p-4">
            <h2 className="text-lg font-semibold mb-3">Add Expense</h2>
            <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
              <input
                className="input md:col-span-2"
                placeholder="Description (e.g., Dinner)"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <input
                className="input md:col-span-1"
                placeholder={`Amount (${trip.currency})`}
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
              />
              <select className="input md:col-span-1" value={payerId} onChange={(e) => setPayerId(e.target.value)}>
                {trip.participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                className="input md:col-span-1"
                value={splitType}
                onChange={(e) => setSplitType(e.target.value as ExpenseSplitType)}
              >
                <option value="equal">Split equally</option>
                <option value="custom">Custom amounts</option>
              </select>
              <button className="btn md:col-span-1" onClick={addExpense} disabled={trip.participants.length === 0}>
                Add
              </button>
            </div>

            <div className="mt-3">
              <div className="label">Involved participants</div>
              <div className="flex flex-wrap gap-2">
                {trip.participants.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={!!participantSelection[p.id]}
                      onChange={(e) =>
                        setParticipantSelection({ ...participantSelection, [p.id]: e.target.checked })
                      }
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </div>

            {splitType === 'custom' && (
              <div className="mt-3">
                <div className="label">Custom amounts per participant</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {involvedIds.map((pid) => {
                    const name = trip.participants.find((p) => p.id === pid)?.name || pid;
                    return (
                      <div key={pid} className="flex items-center gap-2">
                        <span className="w-32 truncate" title={name}>
                          {name}
                        </span>
                        <input
                          className="input"
                          placeholder={formatCents(0, trip.currency)}
                          value={customSharesInput[pid] || ''}
                          onChange={(e) =>
                            setCustomSharesInput({ ...customSharesInput, [pid]: e.target.value })
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="card p-4">
            <h2 className="text-lg font-semibold mb-3">Expenses</h2>
            <ul className="divide-y divide-gray-200">
              {trip.expenses.map((e) => {
                const payer = trip.participants.find((p) => p.id === e.payerId)?.name || 'Unknown';
                return (
                  <li key={e.id} className="py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium truncate">{e.description}</div>
                      <div className="text-sm text-gray-500 truncate">
                        {new Date(e.dateISO).toLocaleString()} ? Paid by {payer} ? {e.splitType}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="font-semibold whitespace-nowrap">
                        {formatCents(e.amountCents, trip.currency)}
                      </div>
                      <button
                        className="px-2 py-1 text-sm text-red-600 hover:underline"
                        onClick={() => removeExpense(e.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
              {trip.expenses.length === 0 && (
                <div className="text-sm text-gray-500">No expenses yet. Add your first one above.</div>
              )}
            </ul>
          </div>
        </div>
      </section>

      <footer className="text-center text-xs text-gray-500 pt-4">
        Built for quick trip expense tracking. Data is stored locally in your browser.
      </footer>
    </div>
  );
}

function ExportButton({ trip }: { trip: Trip }) {
  const onExport = () => {
    const blob = new Blob([JSON.stringify(trip, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${trip.name || 'trip'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <button className="btn" onClick={onExport}>
      Export
    </button>
  );
}

function ImportButton({ onImport }: { onImport: (t: Trip) => void }) {
  const onClick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const text = await file.text();
      try {
        const t = JSON.parse(text) as Trip;
        if (!t || !t.id || !Array.isArray(t.participants) || !Array.isArray(t.expenses)) {
          alert('Invalid trip file.');
          return;
        }
        onImport(t);
      } catch (e) {
        alert('Failed to import trip.');
      }
    };
    input.click();
  };
  return (
    <button className="btn" onClick={onClick}>
      Import
    </button>
  );
}
