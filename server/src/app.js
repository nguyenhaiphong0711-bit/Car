import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import {config} from './config/env.js';
import {routes} from './routes/api.js';
export function createApp(mqtt){
 const app=express(); app.disable('x-powered-by');
 app.use(helmet(),cors({origin:config.origin}),express.json({limit:'1mb'}));
 app.use('/api',routes(mqtt));
 app.use((req,res)=>res.status(404).json({error:'Không tìm thấy endpoint'}));
 app.use((err,req,res,next)=>res.status(err.status || 500).json({error:err.status?err.message:'Không xử lý được yêu cầu'}));
 return app;
}
