import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Navigation from '../src/themes/NavigationIcons.tsx';
import * as ClassicNavigation from '../src/themes/classic/NavigationIcons.tsx';
import * as ModernNavigation from '../src/components/Common/Icons.tsx';
import * as Dashboard from '../src/themes/DashboardIcons.tsx';
import * as ClassicDashboard from '../src/themes/classic/DashboardIcons.tsx';
import * as ModernDashboard from '../src/themes/modern/DashboardIcons.tsx';
import * as Analytics from '../src/themes/AnalyticsIcons.tsx';
import * as ClassicAnalytics from '../src/themes/classic/AnalyticsIcons.tsx';
import * as ModernAnalytics from '../src/themes/modern/AnalyticsIcons.tsx';

const render = component => renderToStaticMarkup(createElement(component, { className: 'test-icon' }));

for (const [group, selected, classic, modern] of [
  ['navigation', Navigation, ClassicNavigation, ModernNavigation],
  ['dashboard', Dashboard, ClassicDashboard, ModernDashboard],
  ['analytics', Analytics, ClassicAnalytics, ModernAnalytics],
]) {
  test(`${group} has distinct classic artwork and preserves the classic default`, () => {
    for (const [name, component] of Object.entries(selected)) {
      assert.equal(render(component), render(classic[name]), `default ${name}`);
      assert.notEqual(render(classic[name]), render(modern[name]), `${name} must have independent theme artwork`);
      assert.match(render(classic[name]), /<svg[^>]+class="test-icon"/);
      assert.match(render(modern[name]), /<svg[^>]+class="test-icon"/);
    }
  });
}

test('both clock drawings respond to the supplied time', () => {
  for (const ClockIcon of [ClassicDashboard.ClockIcon, ModernDashboard.ClockIcon]) {
    const morning = renderToStaticMarkup(createElement(ClockIcon, { hour: 3, minute: 0 }));
    const afternoon = renderToStaticMarkup(createElement(ClockIcon, { hour: 15, minute: 0 }));
    const later = renderToStaticMarkup(createElement(ClockIcon, { hour: 3, minute: 30 }));
    assert.equal(morning, afternoon, 'Clock hands use a 12-hour cycle');
    assert.notEqual(morning, later, 'Clock hands must update with the time');
  }
});
