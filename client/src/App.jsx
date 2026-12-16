import React from 'react';
import {NavLink,Routes,Route} from 'react-router-dom';
import Dashboard from './pages/Dashboard.jsx';
import History from './pages/History.jsx';
import Login from './pages/Login.jsx';
import Control from './pages/Control.jsx';
export default function App(){return <div className="layout"><aside><div className="brand">SEPCS<span>Smart EV Parking</span></div><nav>{[['/','Tổng quan'],['/telemetry','Cảm biến'],['/sessions','Phiên sạc'],['/safety','Cảnh báo'],['/control','Điều khiển'],['/login','Tài khoản']].map(([path,name])=><NavLink key={path} to={path} end>{name}</NavLink>)}</nav><small>Node.js · React · Python AI</small></aside><main><header>TRUNG TÂM QUẢN LÝ BÃI ĐỖ & SẠC ĐIỆN</header><Routes><Route path="/" element={<Dashboard/>}/>{[['telemetry','Dữ liệu cảm biến'],['sessions','Lịch sử phiên sạc'],['safety','Cảnh báo an toàn']].map(([kind,title])=><Route key={kind} path={'/'+kind} element={<History kind={kind} title={title}/>}/>)}<Route path="/control" element={<Control/>}/><Route path="/login" element={<Login/>}/><Route path="*" element={<h1>Không tìm thấy trang</h1>}/></Routes></main></div>;}
