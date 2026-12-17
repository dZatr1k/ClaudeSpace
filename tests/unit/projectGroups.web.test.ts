import { describe, expect, it } from 'vitest';
import type { Project, ProjectGroup } from '@shared/model';
import { groupProjects } from '../../src/renderer/lib/projectGroups';

const P = (name: string, group: string | null = null): Project => ({
  path: `/h/projects/${name}`,
  name,
  isHome: false,
  git: null,
  lastAt: 0,
  chatCount: 0,
  liveSession: null,
  liveStatus: null,
  group,
});
const G = (id: string, name: string, collapsed = false): ProjectGroup => ({ id, name, collapsed });

describe('groupProjects (BACKLOG 21)', () => {
  const groups = [G('g2', 'работа', true), G('g1', 'Игры'), G('g3', 'Пустая')];
  const projects = [P('Site', 'g2'), P('Chess', 'g1'), P('Notes'), P('Api', 'g2'), P('Old', 'gone')];

  it('puts groups on top by name, keeps the agent order inside, the rest below', () => {
    const r = groupProjects(projects, groups, '');
    expect(r.sections.map((s) => [s.group.name, s.projects.map((p) => p.name), s.open])).toEqual([
      ['Игры', ['Chess'], true],
      ['Пустая', [], true],
      ['работа', ['Site', 'Api'], false],
    ]);
    // a project whose group was deleted on another app lands with the rest
    expect(r.rest.map((p) => p.name)).toEqual(['Notes', 'Old']);
  });

  it('filters inside groups, opens collapsed ones and hides groups with nothing to show', () => {
    const r = groupProjects(projects, groups, 'api');
    expect(r.sections.map((s) => [s.group.name, s.projects.map((p) => p.name), s.open])).toEqual([
      ['работа', ['Api'], true],
    ]);
    expect(r.rest).toEqual([]);
    // the group's own name matches: all of its projects
    expect(groupProjects(projects, groups, 'Работ').sections[0]?.projects.map((p) => p.name)).toEqual([
      'Site',
      'Api',
    ]);
  });

  it('without groups is the plain list', () => {
    expect(groupProjects(projects, [], '').rest).toHaveLength(5);
  });
});
