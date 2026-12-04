async (page) => {
    await page.setViewportSize({width: 1024, height: 768});
    await page.goto("http://127.0.0.1:4178/marketplace.html");
    await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    for (const [view, count] of [["desktop", 3], ["mobile", 6]]) {
        const workspace = page.locator(`#${view}-workspace`);
        const cards = workspace.locator(".ct-card");
        if (await cards.count() !== count) throw new Error(`Unexpected card count in the ${view} preview`);
        if (await workspace.locator(".ct-skeleton, .ct-card-leaf").count()) throw new Error("Preview should show loaded cards without leaf labels");
        const clipped = await cards.evaluateAll(nodes => nodes.some(card => {
            const viewport = card.closest(".ct-card-scroll").getBoundingClientRect();
            return card.getBoundingClientRect().bottom > viewport.bottom;
        }));
        if (clipped) throw new Error(`Cards are clipped in the ${view} preview`);
    }
    const mobileGrid = page.locator('#mobile-workspace[data-layout="masonry"] .ct-grid');
    const columns = await mobileGrid.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length);
    if (columns !== 2) throw new Error("Mobile preview should show two masonry columns");
    await page.screenshot({path: "preview.png", animations: "disabled"});
    await page.setViewportSize({width: 160, height: 160});
    await page.goto("http://127.0.0.1:4178/marketplace-icon.svg");
    await page.screenshot({path: "icon.png", omitBackground: true, animations: "disabled"});
    return {icon: "icon.png (160×160)", preview: "preview.png (1024×768)"};
}
