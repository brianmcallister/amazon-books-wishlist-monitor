function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildRow(match) {
  const title = escapeHtml(match.title);
  const url = escapeHtml(match.url);
  const cover = match.image
    ? `<img src="${escapeHtml(match.image)}" alt="${title}" width="72" height="72" style="display:block;width:72px;height:72px;object-fit:cover;border-radius:4px;" />`
    : `<div style="width:72px;height:72px;background-color:#e3e3e3;border-radius:4px;"></div>`;
  const authorLine = match.author
    ? `<div style="font-size:14px;color:#5f6368;margin-top:2px;">${escapeHtml(match.author)}</div>`
    : '';

  return `
    <tr>
      <td style="padding:12px 0;border-top:1px solid #e3e3e3;" colspan="2">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
          <tr>
            <td width="72" valign="middle" style="width:72px;padding-right:12px;">
              <a href="${url}" style="display:block;text-decoration:none;">${cover}</a>
            </td>
            <td valign="middle">
              <div style="font-size:15px;line-height:21px;"><a href="${url}" style="color:#0b57d0;text-decoration:none;">${title}</a></div>
              ${authorLine}
              <div style="font-size:15px;font-weight:bold;color:#1f1f1f;margin-top:2px;">$${match.price.toFixed(2)}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

function buildEmailHtml({ matches, totalScanned, wishlistUrl, priceThreshold }) {
  const sorted = [...matches].sort((a, b) => a.price - b.price);
  const heading =
    sorted.length === 1
      ? `1 book on your wishlist is under $${priceThreshold}`
      : `${sorted.length} books on your wishlist are under $${priceThreshold}`;
  const rows = sorted.map(buildRow).join('');
  const escapedWishlistUrl = escapeHtml(wishlistUrl);

  return `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      @media (max-width: 480px) {
        .container { padding: 20px 16px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#f5f5f5;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
      <tr>
        <td align="center">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:640px;">
            <tr>
              <td class="container" style="background-color:#ffffff;padding:28px 32px;font-family:Arial,Helvetica,sans-serif;">
                <div style="font-size:18px;font-weight:bold;margin-bottom:12px;">${heading}</div>
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                  ${rows}
                </table>
                <div style="font-size:13px;color:#6b6b6b;border-top:1px solid #e3e3e3;padding-top:12px;margin-top:12px;">
                  Scanned ${totalScanned} items from <a href="${escapedWishlistUrl}" style="color:#6b6b6b;">your wishlist</a>.
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

module.exports = { escapeHtml, buildEmailHtml };
