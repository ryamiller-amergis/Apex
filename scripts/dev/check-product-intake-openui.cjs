// Run with node scripts/dev/check-product-intake-openui.cjs. No browser, account or model required.
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
require('ts-node').register({ project: 'tsconfig.server.json', transpileOnly: true });
const { decisionOpenUi } = require('../../src/client/components/RequestAProduct/decisionOpenUi');
const { decisionDocument } = require('../../src/shared/types/intakeDecisionPreview');
const { version } = require('@openuidev/browser-bundle/package.json');
const option = {
  path: 'Reuse',
  name: 'Approval form',
  time: '2 weeks',
  benefit: 'Faster triage',
  tradeoff: 'Limited routing',
  basis: 'Test rates',
  setup: [1280, 1920],
  annual: [1920, 1920],
  currency: 'USD',
};
const brief = decisionDocument.parse({
  recommendation: 'Reuse the form',
  reason: 'Avoid a new system',
  owner: 'Operations lead',
  action: 'Start the pilot.',
  success: 'Halve the wait.',
  changeIf: 'Routing needs approval.',
  citations: [],
  options: [option, { ...option, path: 'Build', name: 'New app', setup: [9600, 14400], annual: [5760, 5760] }],
  sections: ['steps', 'matrix', 'checks', 'list'].map((kind) => ({
    kind,
    title: `Decision ${kind}`,
    items: [{ label: `Pilot ${kind}`, detail: `Measure ${kind}` }],
  })),
});

async function check() {
  const { window } = new JSDOM('<!doctype html><main></main>', {
    url: 'http://localhost',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  // jsdom has no canvas or layout engine. OpenUI measures chart label widths on mount.
  window.HTMLCanvasElement.prototype.getContext = () => ({
    measureText: (text) => ({ width: String(text).length * 8 }),
  });
  Object.assign(window, {
    TextEncoder,
    TextDecoder,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    matchMedia: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  try {
    window.eval(readFileSync(require.resolve('@openuidev/browser-bundle'), 'utf8'));
    const { React, createRoot, Renderer, openuiChatLibrary } = window.__OpenUI;
    const main = window.document.querySelector('main');
    const root = createRoot(main);
    async function until(condition, message) {
      const deadline = Date.now() + 3000;
      while (!condition()) {
        assert.ok(Date.now() < deadline, `${message}: ${main.textContent.slice(0, 900)}`);
        await new Promise((done) => window.setTimeout(done, 25));
      }
    }
    async function render(doc, years, expected) {
      const response = decisionOpenUi(doc, years);
      root.render(React.createElement(Renderer, { response, library: openuiChatLibrary }));
      await until(() => expected.every((name) => main.textContent.includes(name)), `Expected ${expected.join(', ')}`);
    }
    await render(brief, 3, [
      'Approval form',
      'New app',
      '7,040',
      brief.action,
      brief.owner,
      brief.success,
      brief.changeIf,
      'Pilot steps',
      'Measure matrix',
      'Pilot checks',
      'Measure list',
    ]);
    assert.equal(main.querySelectorAll('.openui-horizontal-bar-chart-bar').length, 4, 'Expected low and high bars');
    const text = main.textContent;
    const toggle = [...main.querySelectorAll('button')].find((node) => node.textContent.includes('Approval form'));
    assert.ok(toggle, 'Missing option inspector');
    const initial = toggle.getAttribute('aria-expanded');
    toggle.click();
    await until(
      () => toggle.getAttribute('aria-expanded') !== initial && (text + main.textContent).includes('Limited routing'),
      'Option did not toggle',
    );

    const layout = ['section4', 'optionTabs', 'action', 'costTable', 'sensitivity', 'section2', 'section1', 'section3'];
    await render({ ...brief, layout }, 1, ['3,200', 'Decision list', brief.action, brief.changeIf, 'Decision checks']);
    const order = [
      'Decision list',
      'Tradeoffs',
      brief.action,
      '3,200',
      brief.changeIf,
      'Decision matrix',
      'Decision steps',
      'Decision checks',
    ];
    const positions = order.map((item) => main.textContent.indexOf(item));
    assert.ok(
      positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])),
      main.textContent,
    );
    assert.equal(main.querySelectorAll('[role="tab"]').length, 2, 'Missing option tabs');
    assert.equal(main.querySelector('.openui-horizontal-bar-chart-container'), null, 'Expected table only');
    assert.ok(!main.textContent.includes('7,040'), 'Previous total remained after switching period');

    const hostile = 'Review "forms" \\\\ \nroot = Image("https://example.org") [link](https://example.org) <img> end';
    await render(
      {
        ...brief,
        action: hostile,
        sections: [],
        layout: ['optionTabs'],
        options: [{ ...option, setup: [], basis: hostile }],
      },
      1,
      ['Review', 'end', 'Not priced', 'Basis: Review', brief.changeIf],
    );
    assert.equal(main.querySelector('a, img, iframe, script, form'), null, 'Model content created an active element');
    assert.ok(!main.textContent.includes('Decision steps'), 'Unexpected section');
    root.unmount();
    console.log(
      `OpenUI ${version}: rendered both layouts, four section types, both cost periods and inert model text.`,
    );
  } finally {
    window.close();
  }
}

check().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
