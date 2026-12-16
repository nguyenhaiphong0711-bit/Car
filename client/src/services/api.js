export const base=import.meta.env.VITE_API_URL || '';
let accessToken='';let refreshToken='';
export function setSession(s){accessToken=s?.access_token || '';refreshToken=s?.refresh_token || '';}
export async function api(path,body,retry=true){
 const response=await fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(accessToken?{Authorization:'Bearer '+accessToken}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(response.status===401 && retry && refreshToken && path!=='/auth/refresh') {
  try{setSession(await api('/auth/refresh',{refresh_token:refreshToken},false));return api(path,body,false);}catch{setSession(null);}
 }
 const data=await response.json();if(!response.ok) throw Error(data.error || 'Yêu cầu thất bại');return data;
}
