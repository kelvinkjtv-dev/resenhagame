const DATA={hub:require("./_data/hub"),xixi:require("./_data/xixi"),boliche:require("./_data/boliche"),corre:require("./_data/corre"),sinuca:require("./_data/sinuca"),domino:require("./_data/domino"),uno:require("./_data/uno"),favicon:require("./_data/favicon"),apple:require("./_data/apple-touch"),icon192:require("./_data/icon-192"),icon512:require("./_data/icon-512"),maskable:require("./_data/maskable-512")};
module.exports=(req,res)=>{
  const g=(req.query&&req.query.g)||"hub";
  const img=DATA[g]||DATA.hub;
  const buf=Buffer.from(img.data,"base64");
  res.setHeader("Content-Type",img.type);
  res.setHeader("Content-Length",buf.length);
  res.setHeader("Cache-Control","public, max-age=31536000, immutable");
  res.status(200).send(buf);
};
