# The rider's body for js/rider.js, made from the MakeHuman data in the npm package ara3d-data (CC0, see assets/rider/LICENSE.txt):
#   npm pack ara3d-data, unpack it, then: python3 tools/rider_bake.py <package>/assets assets/rider
# A slim trained man of 1.80 m, his clothes let out from the body, how far along arm and leg each point is (the shader
# paints jersey, shorts, socks and gloves by that), 57 bones. Two versions: whole (own rider) and light (Low, group riders).
import json,gzip,struct,sys,numpy as np
R=sys.argv[1].rstrip('/')+'/'
def pack(f):
    b=gzip.decompress(open(R+f,'rb').read()); n=struct.unpack('<I',b[4:8])[0]; h=json.loads(b[8:8+n]); o=8+n; T={'Uint32Array':'<u4','Uint8Array':'u1','Float32Array':'<f4','Uint16Array':'<u2'}
    return h['meta'],{a['name']:np.frombuffer(b,T[a['type']],a['length'],o+a['offset']) for a in h['arrays']}
M,A=pack('base.pack'); TM,TA=pack('targets.pack'); T=TM['targets']; P=A['positions'].reshape(-1,3).astype(float).copy()
def tgt(k,w):
    o,n,s=T[k]; i=np.cumsum(TA['idx'][o:o+n].astype(np.int64))
    d=np.stack([((TA[c+'hi'][o:o+n].astype(np.uint16)<<8)|TA[c+'lo'][o:o+n]).astype(np.int64).cumsum().__and__(65535).astype(np.uint16).view(np.int16) for c in 'xyz'],1)*s
    np.add.at(P,i,d*w)
for k,w in {'macrodetails/caucasian-male-young':1,'macrodetails/universal-male-young-averagemuscle-minweight':.36,'macrodetails/universal-male-young-averagemuscle-averageweight':.34,'macrodetails/universal-male-young-maxmuscle-minweight':.18,'macrodetails/universal-male-young-maxmuscle-averageweight':.12}.items(): tgt(k,w)
for k,w in {'hip/hip-scale-horiz-decr':.5,'torso/torso-vshape-incr':.35,'buttocks/buttocks-volume-decr':.5,'torso/torso-scale-horiz-incr':.1}.items():
    if k in T: tgt(k,w)
    else: print('missing',k)
J={k:P[v].mean(0) for k,v in M['joints'].items()}
par={b['name']:b['parent'] for b in M['bones']}
def rep(n):
    while n:
        s=n.split('.')[0]
        if s in('spine01','spine02','spine03','spine04','spine05','neck01','neck02','head','clavicle','shoulder01','upperarm01','lowerarm01','lowerarm02','wrist','upperleg01','lowerleg01','foot') or s.startswith('finger'): return n
        if s=='root' or s.startswith('pelvis'): return 'root'
        n=par[n]
    return 'root'
names=[b['name'] for b in M['bones']]; R_={n:rep(n) for n in names}; B=sorted(set(R_.values())); bi={n:i for i,n in enumerate(B)}
NV=13380; W=np.zeros((NV,len(B)))
for v in range(NV):
    for q in range(A['wOff'][v],A['wOff'][v+1]): W[v,bi[R_[names[A['wBone'][q]]]]]+=A['wVal'][q]
W/=np.maximum(W.sum(1,keepdims=True),1e-9)
S=.1; ymin=P[:NV,1].min(); H=(P[:NV,1].max()-ymin)*S; f=S*1.80/H; print('height',H)
X=(P[:NV]-[0,ymin,0])*f; J={k:(v-[0,ymin,0])*f for k,v in J.items()}
F=A['faceVerts'].reshape(-1,4).astype(int); FU=A['faceUVs'].reshape(-1,4).astype(int)
col=lambda *p: sum(W[:,bi[b]] for b in B if b.split('.')[0].startswith(p))
arm=col('upperarm','lowerarm','wrist','finger'); leg=col('upperleg','lowerleg','foot'); head=col('head','neck')
def along(a,b,c,x):   # 0..1 on the first limb, 1..2 on the second, beyond 2 past the end
    d1=b-a; d2=c-b; t1=((x-a)@d1)/(d1@d1); t2=((x-b)@d2)/(d2@d2); return np.where(t2>0,1+t2,np.minimum(t1,1))
aT=np.zeros(NV); lT=np.zeros(NV)
for s,m in(('L',X[:,0]>0),('R',X[:,0]<=0)):
    j=lambda n:J[n+'.'+s+'____head']
    t=along(j('upperarm01'),j('lowerarm01'),j('wrist'),X); aT=np.where(m&(arm>.02),np.maximum(t,0),aT)
    t=along(j('upperleg01'),j('lowerleg01'),j('foot'),X); lT=np.where(m&(leg>.02),np.maximum(t,0),lT)
# the clothes: smoothed over the body beneath, then let out a few millimetres
E=set()
for q in F:
    for k in range(4): a,b=q[k],q[(k+1)%4]; E.add((min(a,b),max(a,b)))
E=np.array([e for e in E if e[1]<NV]); deg=np.bincount(E.ravel(),minlength=NV)
cloth=((arm>.02)&(aT<.76))|((leg>.02)&(lT<.86)&(lT>=0))|((arm<=.02)&(leg<=.02))
neck=J['neck01____head']; cloth&=~((head>.5)|(X[:,1]>neck[1]+.035)); soft=cloth.astype(float)
def lap(V,w,n,l=.5):
    for _ in range(n):
        m=np.zeros_like(V); np.add.at(m,E[:,0],V[E[:,1]]); np.add.at(m,E[:,1],V[E[:,0]]); V=V+(m/np.maximum(deg,1)[:,None]-V)*l*w[:,None]
    return V
for _ in range(3): soft=lap(soft[:,None],cloth.astype(float),1)[:,0]
def normals(V):
    N=np.zeros_like(V); n=np.cross(V[F[:,2]]-V[F[:,0]],V[F[:,3]]-V[F[:,1]])
    for k in range(4): np.add.at(N,F[:,k],n)
    return N/np.maximum(np.linalg.norm(N,axis=1,keepdims=True),1e-12)
seat=soft*np.exp(-(X[:,0]/.07)**4)*(X[:,2]<0)*np.exp(-((X[:,1]-J['root____head'][1]+.03)/.13)**4)*(leg<.6)   # (shorts and jersey span the seat)
Y=lap(lap(X,seat,60),soft,10); Y+=normals(Y)*(soft*.0075)[:,None]
# back pockets of the jersey, filled a little
by=(X[:,1]-J['root____head'][1]); k=np.exp(-((by-.10)/.05)**2)*np.exp(-(X[:,0]/.1)**4)*(normals(X)[:,2]<-.3)*soft; Y[:,2]-=k*.014
N=normals(Y)
foot=col('foot')
def write(name,Y,X,W,kind,foot,F,FU,uvs):
    keep=~((foot>.6)[F].all(1)&(X[F,1].max(1)<J['foot.L____head'][1])); F=F[keep]; FU=FU[keep]          # (the shoes take their place)
    N=np.zeros_like(Y); n=np.cross(Y[F[:,2]]-Y[F[:,0]],Y[F[:,3]]-Y[F[:,1]])
    for k in range(4): np.add.at(N,F[:,k],n)
    N/=np.maximum(np.linalg.norm(N,axis=1,keepdims=True),1e-12)
    key={};vi=[];ui=[];tri=[]
    def g(v,u):
        if (v,u) not in key: key[(v,u)]=len(vi); vi.append(v); ui.append(u)
        return key[(v,u)]
    for q,u in zip(F,FU):
        i=[g(int(a),int(b)) for a,b in zip(q,u)]; tri+=[i[0],i[1],i[2]]
        if q[3]!=q[0]: tri+=[i[0],i[2],i[3]]
    vi=np.array(vi); o=np.argsort(-W[vi],1)[:,:4]; w=np.take_along_axis(W[vi],o,1); w/=w.sum(1,keepdims=True)
    w8=np.round(w*255).astype(int); w8[:,0]+=255-w8.sum(1)
    i16=lambda a,s:np.round(np.clip(a/s,-1,1)*32767); u16=lambda a,s:np.round(np.clip(a/s,0,1)*65535)
    n4=np.zeros((len(vi),4)); n4[:,:3]=np.round(N[vi]*127); r4=np.zeros((len(vi),4)); r4[:,:3]=i16(X[vi],2); p4=r4.copy(); p4[:,:3]=i16(Y[vi],2)
    b=b'';hd=[]
    for nm,a,t,s in (('position',p4,'<i2',2),('normal',n4,'i1',1),('uv',u16(uvs[np.array(ui)],1),'<u2',1),('rest',r4,'<i2',2),('cloth',u16(kind[vi],3),'<u2',3),('skinIndex',o,'u1',0),('skinWeight',w8,'u1',1),('index',np.array(tri),'<u2',0)):
        a=np.asarray(a).astype(t); hd.append([nm,len(b),int(a.size),1 if a.ndim==1 else a.shape[1],t.replace('<',''),s]); b+=a.tobytes(); b+=b'\0'*(-len(b)%4)
    open(f'{O}/{name}.bin','wb').write(b); print(name,len(vi),'points',len(tri)//3,'triangles',len(b),'bytes'); return hd
O=sys.argv[2]; kind=np.stack([aT,lT,head,arm],1); UV=A['uvs'].reshape(-1,2)
out={'bones':B,'joints':{k:[round(float(c),4) for c in v] for k,v in J.items() if k.split('____')[0] in B}}
out['whole']=write('whole',Y,X,W,kind,foot,F,FU,UV)
# the light one: a coarser skin over the same body, each of its points held by three of the whole body's
m,p=pack('proxies/body_male1591.pack'); r=p['refs'].reshape(-1,3).astype(int); r=np.array([[v if v<NV else int(np.argmin(((P[:NV]-P[v])**2).sum(1))) for v in q] for q in r]); w=p['weights'].reshape(-1,3); at=lambda a:np.einsum('ij,ijk->ik',w,a[r])
off=p['offsets'].reshape(-1,3)*np.array([abs(P[a,k]-P[b,k])/d for k,(a,b,d) in enumerate(m['scale'])])*f
out['light']=write('light',at(Y)+off,at(X)+off,at(W),at(kind),at(foot[:,None])[:,0],p['faceVerts'].reshape(-1,4).astype(int),p['faceUVs'].reshape(-1,4).astype(int),p['uvs'].reshape(-1,2))
json.dump(out,open(O+'/rider.json','w'),separators=(',',':'))
