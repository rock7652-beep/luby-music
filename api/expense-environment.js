// No credentials or business records are returned by this endpoint.
export default function handler(req,res){
  res.setHeader('Cache-Control','no-store, max-age=0');
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  return res.status(200).json({preview:process.env.VERCEL_ENV==='preview'});
}
