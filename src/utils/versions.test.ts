import { describe, expect, it } from 'vitest';

import {
  compareVersions,
  isVersionRange,
  labelVersion,
  labelVersions,
  matchInstalledVersion,
  resolveVersion,
  versionMatches,
} from './versions.js';

describe('versionMatches', () => {
  it('matches release numbers segment by segment', () => {
    expect(versionMatches('1.10', '1.10.3')).to.be.true;
    expect(versionMatches('1.10.3', '1.10.3')).to.be.true;
    expect(versionMatches('22', '22.11.0')).to.be.true;
    expect(versionMatches('v22', '22.11.0')).to.be.true;
    expect(versionMatches('22.11.0', 'v22.11.0')).to.be.true;

    // The old substring comparison matched these
    expect(versionMatches('1.1', '1.10.3')).to.be.false;
    expect(versionMatches('22', '1.22.0')).to.be.false;
    expect(versionMatches('1.10.3', '1.10')).to.be.false;
  });

  it('matches ranges against plain release numbers', () => {
    expect(versionMatches('>=1.4', '1.10.5')).to.be.true;
    expect(versionMatches('>=1.4', '1.3.0')).to.be.false;
    expect(versionMatches('>=22.12', '24.3.0')).to.be.true;
    expect(versionMatches('^20', '20.11.1')).to.be.true;
    expect(versionMatches('>=20 <23', '23.0.0')).to.be.false;
    expect(versionMatches('3.x', '3.12')).to.be.true;
    expect(versionMatches('>=3.11', 'miniconda3-latest')).to.be.false;
  });

  it('matches current against anything and latest / lts against the newest release', () => {
    expect(versionMatches('current', '1.0.0')).to.be.true;
    expect(versionMatches('latest', '1.10.5', { latest: '1.10.5' })).to.be.true;
    expect(versionMatches('latest', '1.10.4', { latest: '1.10.5' })).to.be.false;
    expect(versionMatches('lts', 'v24.3.0', { lts: '24.3.0' })).to.be.true;
    // Without the newest release a keyword can't be confirmed
    expect(versionMatches('latest', '1.10.5')).to.be.false;
  });

  it('matches other names exactly', () => {
    expect(versionMatches('miniconda3-latest', 'miniconda3-latest')).to.be.true;
    expect(versionMatches('16.3 Beta', '16.3')).to.be.false;
  });
});

describe('isVersionRange', () => {
  it('tells ranges from release numbers and keywords', () => {
    expect(isVersionRange('>=1.4')).to.be.true;
    expect(isVersionRange('^22')).to.be.true;
    expect(isVersionRange('22.x')).to.be.true;
    expect(isVersionRange('>=20 <23')).to.be.true;
    expect(isVersionRange('22')).to.be.false;
    expect(isVersionRange('1.10.3')).to.be.false;
    expect(isVersionRange('latest')).to.be.false;
    expect(isVersionRange('miniconda3-latest')).to.be.false;
  });
});

describe('compareVersions', () => {
  it('compares numerically', () => {
    expect(compareVersions('1.10.0', '1.9.3')).to.be.greaterThan(0);
    expect(compareVersions('v2.0.0', '2.0.0')).to.eq(0);
    expect(compareVersions('1.10', '1.10.1')).to.be.lessThan(0);
  });
});

describe('labelVersion', () => {
  it('reports the desired wording when the installed version fits', () => {
    expect(labelVersion('>=1.4', '1.10.5')).to.eq('>=1.4');
    expect(labelVersion('current', '1.3.0')).to.eq('current');
    expect(labelVersion('latest', '1.10.5', { latest: '1.10.5' })).to.eq('latest');
  });

  it('reports the installed version when it does not fit', () => {
    expect(labelVersion('>=1.4', '1.3.0')).to.eq('1.3.0');
    expect(labelVersion('latest', '1.10.4', { latest: '1.10.5' })).to.eq('1.10.4');
    expect(labelVersion(undefined, '1.3.0')).to.eq('1.3.0');
  });
});

describe('labelVersions', () => {
  it('labels the newest installed version each entry fits', () => {
    expect(labelVersions(['>=22.12'], ['20.11.1', '22.12.0', '24.3.0'])).to.deep.eq(['20.11.1', '22.12.0', '>=22.12']);
    expect(labelVersions(['current'], ['20.11.1', '22.12.0'])).to.deep.eq(['20.11.1', 'current']);
  });

  it('reports one installed version once per entry it satisfies', () => {
    expect(labelVersions(['latest', '24.3.0'], ['20.11.1', '24.3.0'], { latest: '24.3.0' }))
      .to.deep.eq(['20.11.1', 'latest', '24.3.0']);
  });

  it('keeps versions no entry claims and works without desired entries (import)', () => {
    expect(labelVersions([], ['20.11.1', '24.3.0'])).to.deep.eq(['20.11.1', '24.3.0']);
    expect(labelVersions(['>=30'], ['20.11.1'])).to.deep.eq(['20.11.1']);
  });

  it('accepts values a resource already labelled', () => {
    expect(labelVersions(['lts', 'current'], ['20.11.1', 'lts'])).to.deep.eq(['current', 'lts']);
  });
});

describe('matchInstalledVersion', () => {
  it('finds the installed version an entry refers to', () => {
    expect(matchInstalledVersion('>=22', ['20.1.0', '22.3.0', '23.1.0'])).to.eq('23.1.0');
    expect(matchInstalledVersion('22', ['20.1.0', '22.3.0'])).to.eq('22.3.0');
    expect(matchInstalledVersion('>=30', ['20.1.0'])).to.eq(null);
  });
});

describe('resolveVersion', () => {
  const releases = ['20.11.1', '22.12.0', '23.4.0', '24.3.0', '25.1.0', '25.2.0-rc.1'];
  const ltsReleases = ['20.11.1', '22.12.0', '24.3.0'];

  it('resolves keywords', () => {
    expect(resolveVersion('latest', { releases, ltsReleases })).to.eq('25.1.0');
    expect(resolveVersion('lts', { releases, ltsReleases })).to.eq('24.3.0');
    expect(resolveVersion('current', { releases, ltsReleases })).to.eq('24.3.0');
    expect(resolveVersion('current', { releases })).to.eq('25.1.0');
  });

  it('resolves ranges to the newest LTS inside them, else the newest release', () => {
    expect(resolveVersion('>=22.12', { releases, ltsReleases })).to.eq('24.3.0');
    expect(resolveVersion('>=25', { releases, ltsReleases })).to.eq('25.1.0');
    expect(resolveVersion('>=26', { releases, ltsReleases })).to.eq(null);
  });

  it('resolves release numbers to that release or the newest starting with it', () => {
    expect(resolveVersion('22.12.0', { releases })).to.eq('22.12.0');
    expect(resolveVersion('23', { releases })).to.eq('23.4.0');
    expect(resolveVersion('25.2.0-rc.1', { releases })).to.eq('25.2.0-rc.1');
    expect(resolveVersion('19', { releases })).to.eq(null);
  });
});
