// Project list with groups (BACKLOG 21): groups on top by name, the projects without a group below. Inside a group
// the projects keep the agent's order (latest activity first).
import type { Project, ProjectGroup } from '@shared/model';
import { matches } from './format';

export interface GroupSection {
  group: ProjectGroup;
  projects: Project[];
  /** shown open: not collapsed, or a filter is typed (matches inside a collapsed group must be visible) */
  open: boolean;
}

export interface GroupedProjects {
  sections: GroupSection[];
  /** projects without a group (or whose group is gone) */
  rest: Project[];
}

export function groupProjects(projects: Project[], groups: ProjectGroup[], filter: string): GroupedProjects {
  const f = filter.trim();
  const hit = (p: Project) => matches(f, p.name, p.path, p.git?.branch);
  const byId = new Map(groups.map((g) => [g.id, [] as Project[]]));
  const rest: Project[] = [];
  for (const p of projects) {
    const l = p.group ? byId.get(p.group) : undefined;
    if (l) l.push(p);
    else if (hit(p)) rest.push(p);
  }
  const sections: GroupSection[] = [];
  for (const g of [...groups].sort((a, b) => a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' }))) {
    const all = byId.get(g.id) ?? [];
    if (!f) {
      sections.push({ group: g, projects: all, open: !g.collapsed });
      continue;
    }
    // a typed filter: a group whose name matches shows all its projects, otherwise only the matching ones
    const shown = matches(f, g.name) ? all : all.filter(hit);
    if (shown.length) sections.push({ group: g, projects: shown, open: true });
  }
  return { sections, rest };
}
