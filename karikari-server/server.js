const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const products=require('../catalog.js');

const projectRoot=path.resolve(__dirname,'..');
const imageRoot=path.join(projectRoot,'gadget-images');
const secretKey=process.env.PAYSTACK_SECRET_KEY;
const appBaseUrl=process.env.APP_BASE_URL||'http://localhost:3000';
const maxBodyBytes=16*1024;

class HttpError extends Error{
 constructor(status,message){super(message);this.status=status}
}

function sendJson(response,status,payload){
 response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 response.end(JSON.stringify(payload));
}

function readJson(request){
 return new Promise((resolve,reject)=>{
  const declaredLength=Number(request.headers['content-length']||0);
  if(declaredLength>maxBodyBytes){reject(new HttpError(413,'Request body is too large.'));return}
  const chunks=[];let length=0;let tooLarge=false;
  request.on('data',chunk=>{
   length+=chunk.length;
   if(length>maxBodyBytes){tooLarge=true;return}
   chunks.push(chunk);
  });
  request.on('end',()=>{
   if(tooLarge){reject(new HttpError(413,'Request body is too large.'));return}
   try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}
   catch{reject(new HttpError(400,'Request body must be valid JSON.'))}
  });
  request.on('error',reject);
 });
}

function validateCart(value){
 if(!Array.isArray(value)||value.length===0||value.length>products.length)throw new HttpError(400,'Your cart is empty or invalid.');
 const seen=new Set();
 const lines=value.map(line=>{
  if(!line||!Number.isInteger(line.id)||line.id<0||line.id>=products.length||!Number.isInteger(line.quantity)||line.quantity<1||line.quantity>20||seen.has(line.id))throw new HttpError(400,'Your cart contains an invalid product or quantity.');
  seen.add(line.id);
  const product=products[line.id];
  return {id:line.id,name:product[0],quantity:line.quantity,unit_price_ghs:product[3]};
 });
 return lines;
}

function appUrl(){
 let base;
 try{base=new URL(appBaseUrl)}
 catch{throw new HttpError(500,'APP_BASE_URL must be a valid URL.')}
 if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new HttpError(500,'APP_BASE_URL must be a public base URL without credentials, query, or fragment.');
 if(base.protocol!=='https:'&&base.hostname!=='localhost'&&base.hostname!=='127.0.0.1')throw new HttpError(500,'APP_BASE_URL must use HTTPS outside local development.');
 return base;
}

async function paystackRequest(endpoint,options){
 if(!secretKey)throw new HttpError(503,'Payments are not configured. Set PAYSTACK_SECRET_KEY on the server.');
 let response;
 try{
  response=await fetch(`https://api.paystack.co${endpoint}`,{
   ...options,
   headers:{Authorization:`Bearer ${secretKey}`,'Content-Type':'application/json'}
  });
 }catch(error){throw new HttpError(502,'Could not connect to Paystack. Please try again.')}
 let result;
 try{result=await response.json()}
 catch{throw new HttpError(502,'Paystack returned an invalid response.')}
 if(!response.ok||result.status!==true)throw new HttpError(502,'Paystack could not process the payment request. Check the merchant account configuration.');
 return result.data;
}

async function initializePayment(request,response){
 const body=await readJson(request);
 if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'Request body must be a JSON object.');
 if(typeof body.email!=='string'||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()))throw new HttpError(400,'Enter a valid email address for the payment receipt.');
 const lines=validateCart(body.items);
 const amount=Math.round(lines.reduce((total,line)=>total+line.unit_price_ghs*line.quantity,0)*100);
 if(!Number.isSafeInteger(amount)||amount<=0)throw new HttpError(400,'The cart total is invalid.');
 const base=appUrl();
 const metadata={
  store:'karikari-gadgets',
  expected_amount_pesewas:amount,
  expected_currency:'GHS',
  items:lines
 };
 const data=await paystackRequest('/transaction/initialize',{
  method:'POST',
  body:JSON.stringify({
   email:body.email.trim(),
   amount,
   currency:'GHS',
   channels:['mobile_money'],
   callback_url:new URL('/?payment=complete',base).toString(),
   metadata
  })
 });
 if(typeof data.authorization_url!=='string'||typeof data.reference!=='string')throw new HttpError(502,'Paystack did not return a valid checkout session.');
 sendJson(response,200,{authorization_url:data.authorization_url,reference:data.reference});
}

async function verifyPayment(request,response){
 const body=await readJson(request);
 if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'Request body must be a JSON object.');
 if(typeof body.reference!=='string'||! /^[A-Za-z0-9_-]{6,100}$/.test(body.reference))throw new HttpError(400,'Payment reference is invalid.');
 const data=await paystackRequest(`/transaction/verify/${encodeURIComponent(body.reference)}`,{method:'GET'});
 const metadata=data.metadata;
 if(data.status!=='success')throw new HttpError(409,'Paystack has not confirmed this payment yet. Wait a moment, then retry verification.');
 if(data.reference!==body.reference||data.currency!=='GHS'||data.channel!=='mobile_money'||!metadata||metadata.store!=='karikari-gadgets'||metadata.expected_currency!=='GHS'||!Number.isSafeInteger(metadata.expected_amount_pesewas)||data.amount!==metadata.expected_amount_pesewas){
  throw new HttpError(409,'The payment could not be matched to this store checkout. Contact the store before retrying.');
 }
 sendJson(response,200,{verified:true,reference:data.reference});
}

function serveFile(filePath,response){
 fs.readFile(filePath,(error,content)=>{
  if(error){
   if(error.code==='ENOENT'){sendJson(response,404,{error:'Not found.'});return}
   console.error('Could not read storefront file:',error);
   sendJson(response,500,{error:'Could not load the storefront.'});
   return;
  }
  const extension=path.extname(filePath).toLowerCase();
  const contentType=extension==='.html'?'text/html; charset=utf-8':extension==='.js'?'text/javascript; charset=utf-8':extension==='.jfif'?'image/jpeg':'application/octet-stream';
  response.writeHead(200,{'Content-Type':contentType,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  response.end(content);
 });
}

async function handleRequest(request,response){
 const url=new URL(request.url,'http://localhost');
 if(request.method==='POST'&&url.pathname==='/api/payments/initialize'){await initializePayment(request,response);return}
 if(request.method==='POST'&&url.pathname==='/api/payments/verify'){await verifyPayment(request,response);return}
 if(url.pathname.startsWith('/api/')){sendJson(response,404,{error:'Payment endpoint not found.'});return}
 if(request.method!=='GET'){response.writeHead(405,{Allow:'GET, POST'});response.end('Method not allowed.');return}

 let pathname;
 try{pathname=decodeURIComponent(url.pathname)}
 catch{sendJson(response,400,{error:'Request path is invalid.'});return}
 let filePath;
 if(pathname==='/')filePath=path.join(projectRoot,'Karikari Gadgets.html');
 else if(pathname==='/catalog.js')filePath=path.join(projectRoot,'catalog.js');
 else if(/^\/gadget-images\/[A-Za-z0-9._-]+$/.test(pathname))filePath=path.join(imageRoot,path.basename(pathname));
 else{sendJson(response,404,{error:'Not found.'});return}
 serveFile(filePath,response);
}

const port=Number(process.env.PORT||3000);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT must be an integer between 1 and 65535.');
const server=http.createServer((request,response)=>{
 handleRequest(request,response).catch(error=>{
  if(error instanceof HttpError){sendJson(response,error.status,{error:error.message});return}
  console.error('Unhandled server error:',error);
  if(!response.headersSent)sendJson(response,500,{error:'An unexpected server error occurred.'});
  else response.destroy();
 });
});
server.listen(port,()=>console.log(`Karikari Gadgets server listening at ${appBaseUrl}`));
