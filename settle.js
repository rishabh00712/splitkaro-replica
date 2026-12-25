// balances: [{ id, balance }] in paise. positive = gets money, negative = pays
function greedy(list) {
  const result = [];
  while (true) {
    list.sort((a, b) => a.balance - b.balance);
    const debtor = list[0];
    const creditor = list[list.length - 1];
    if (!debtor || debtor.balance >= 0 || creditor.balance <= 0) return result;
    const amount = Math.min(-debtor.balance, creditor.balance);
    result.push({ from: debtor.id, to: creditor.id, amount });
    debtor.balance += amount;
    creditor.balance -= amount;
  }
}

function minTransactions(balances) {
  const list = balances.filter((b) => b.balance !== 0).map((b) => ({ id: b.id, balance: b.balance }));
  const n = list.length;
  if (n > 15) return greedy(list); // exact search is too slow for big groups

  // payments needed = people - number of sub-groups whose balances add to 0,
  // so find the largest number of such sub-groups
  const sum = new Array(1 << n).fill(0);
  const count = new Array(1 << n).fill(0);
  for (let mask = 1; mask < 1 << n; mask++) {
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue;
      sum[mask] = sum[mask ^ (1 << i)] + list[i].balance;
      count[mask] = Math.max(count[mask], count[mask ^ (1 << i)]);
    }
    if (sum[mask] === 0) count[mask]++;
  }

  // walk back to get the sub-groups, then settle each one
  const result = [];
  let mask = (1 << n) - 1;
  let group = [];
  while (mask) {
    const need = count[mask] - (sum[mask] === 0 ? 1 : 0);
    const i = list.findIndex((_, k) => mask & (1 << k) && count[mask ^ (1 << k)] === need);
    group.push({ ...list[i] });
    mask ^= 1 << i;
    if (sum[mask] === 0) {
      result.push(...greedy(group));
      group = [];
    }
  }
  return result;
}

module.exports = { minTransactions, greedy };