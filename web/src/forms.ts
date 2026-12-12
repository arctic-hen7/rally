import type { Data } from './api';
import type { Model } from './models';
import type { Skill } from './skills';

export type Field = {
    key: string;
    label: string;
    type?: string;
    when?: string;
    values?: string[];
    placeholder?: string;
    suggestions?: string[];
    required?: boolean;
    options?: { value: string; label: string }[];
    models?: Model[];
    skills?: Skill[];
    // Names already used in the field's scope, such as a mission's checkout directories
    taken?: string[];
};
export type Form = {
    title: string;
    intro?: string;
    fields: Field[];
    op?: string;
    initial?: Data;
    submit?: string;
    reveal?: string;
};

export const options = (rows: any[], value = 'id') =>
    rows.map((r) => ({ value: r[value], label: r.name || r.title || r[value] }));
export const required = (key: string, label: string, type = 'text'): Field => ({
    key,
    label,
    type,
    required: true,
});
export const choice = (key: string, label: string, items: any[]): Field => ({
    key,
    label,
    options: items,
    required: true,
});
