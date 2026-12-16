export function nextState(previous, result, now) {
  const failures = result.ok ? 0 : (previous?.failures || 0) + 1;
  const incident = failures >= 2;
  const saved = { ...result, checkedAt: now, failures, incident };
  let message = null;
  if (incident && !previous?.incident) {
    const labels = { PRICES: "nieaktualne ceny", SEC: "brak aktualnej kontroli SEC", DASHBOARD: "brak odpowiedzi dashboardu" };
    message = "Stock Radar | Alarm po dwoch kontrolach\n" + result.problems.map(k => labels[k]).join(", ");
    if (result.due) message += "\nWymagana sesja " + result.due + ". Opublikowana sesja " + result.session + ".";
  }
  if (result.ok && previous?.incident) {
    message = "Stock Radar | Dane znowu dostepne\nSesja " + result.session + ". Aktualne ceny " + result.fresh + "/" + result.total + ".";
  }
  return { saved, message };
}
