import { PencilLine } from 'lucide-react';
import { CheckLabel, IconButton } from './components/controls';
import { Section, SettingRow } from './components/layout';
import type { Data } from './api';
import type { Field, Form } from './forms';

export type Skill = {
    id: string;
    name: string;
    description?: string;
    private?: boolean;
    introduce?: boolean;
};

const ids = (skills: Skill[] = []) => skills.map((s) => s.id);

// Chooses the skills an agent or mission uses. Skills already attached stay listed even when the
// person couldn't attach them again, so saving doesn't silently drop them.
export const skillsField = (all: Skill[], attached: Skill[] = []): Field => ({
    key: 'skills',
    label: 'Skills',
    type: 'skills',
    skills: all.filter((s) => s.introduce || ids(attached).includes(s.id)),
});

export const attachedSkills = (attached: Skill[] = []) => ({ skills: ids(attached) });

export function SkillPicker({
    label,
    skills,
    value,
    attached,
    confirmed,
    change,
}: {
    label: string;
    skills: Skill[];
    value: string[];
    attached: string[];
    confirmed: boolean;
    change: (next: { skills: string[]; confirm_skills: boolean }) => void;
}) {
    const sharing = skills.some((s) => s.private && value.includes(s.id) && !attached.includes(s.id));
    return (
        <fieldset className="grid min-w-0 gap-1">
            <legend className="mb-2 text-[13px] font-medium text-secondary">{label}</legend>
            {skills.length ? (
                skills.map((s) => (
                    <CheckLabel key={s.id}>
                        <input
                            type="checkbox"
                            checked={value.includes(s.id)}
                            onChange={(e) =>
                                change({
                                    skills: e.target.checked
                                        ? [...value, s.id]
                                        : value.filter((id) => id !== s.id),
                                    confirm_skills: confirmed,
                                })
                            }
                        />
                        <span className="grid min-w-0">
                            <span className="text-ink">
                                {s.name}
                                {s.private && <small className="text-muted"> · Private</small>}
                            </span>
                            {s.description && <small className="text-muted">{s.description}</small>}
                        </span>
                    </CheckLabel>
                ))
            ) : (
                <small className="text-muted">No skills yet. Create or import one under Skills.</small>
            )}
            {sharing && (
                <CheckLabel>
                    <input
                        type="checkbox"
                        required
                        checked={confirmed}
                        onChange={(e) => change({ skills: value, confirm_skills: e.target.checked })}
                    />
                    Share the private skills I've added, and their secrets, with everyone who can use them
                    here
                </CheckLabel>
            )}
        </fieldset>
    );
}

// The skills attached to an agent or mission, edited with the same picker as its create form
export function SkillsSection({
    attached = [],
    all,
    op,
    target,
    edit,
}: {
    attached?: Skill[];
    all: Skill[];
    op: string;
    target: Data;
    edit?: (form: Form) => void;
}) {
    return (
        <Section
            title="Skills"
            action={
                edit && (
                    <IconButton
                        title="Edit skills"
                        onClick={() =>
                            edit({
                                title: 'Edit skills',
                                op,
                                initial: { ...target, ...attachedSkills(attached) },
                                fields: [skillsField(all, attached)],
                            })
                        }
                    >
                        <PencilLine />
                    </IconButton>
                )
            }
        >
            {attached.length ? (
                attached.map((s) => (
                    <SettingRow key={s.id}>
                        <span className="text-ink">{s.name}</span>
                        {s.description && <small>{s.description}</small>}
                    </SettingRow>
                ))
            ) : (
                <p className="text-muted">No skills attached.</p>
            )}
        </Section>
    );
}
