import React,{useEffect,useState} from 'react';
import {io} from 'socket.io-client';
import {api,base,setSession} from '../services/api';
export default function History({kind,title}){const [rows,setRows]=useState([]),[error,setError]=useState('');useEffect(()=>{setRows([]);setError('');api('/'+kind).then(d=>setRows(d.data)).catch(e=>setError(e.message));},[kind]);const columns=rows.length?Object.keys(rows[0]):[];return <><h1>{title}</h1>{error&&<p role="alert">{error}</p>}<div className="panel table"><table><thead><tr>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={r.id??i}>{columns.map(c=><td key={c}>{String(r[c]??'—')}</td>)}</tr>)}</tbody></table>{!error&&!rows.length&&<p>Chưa có bản ghi.</p>}</div></>;}
