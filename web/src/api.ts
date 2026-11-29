export type Data = Record<string, any>;
export async function api(op: string, data: Data = {}, auth = false) {
    const response = await fetch(`/${auth ? 'auth' : 'api'}/${op}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || response.statusText);
    return result;
}

export async function confirmMembershipChange(op: string, data: Data) {
    if (!['member.remove', 'group.remove', 'account.role'].includes(op)) return true;
    const { affected } = await api(op, { ...data, preview: true });
    if (!affected.length) return true;
    if (
        !window.confirm(
            'Hosted Git access will pause for these repositories until another member takes over:\n\n' +
                affected.join('\n') +
                '\n\nContinue?',
        )
    )
        return false;
    data.confirm = true;
    return true;
}
