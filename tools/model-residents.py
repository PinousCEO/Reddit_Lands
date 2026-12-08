"""Sculpt and export the original Lands tabletop citizens. Run with Python and NumPy.

The profiles and garment patterns below are in local coordinates, facing +Z.
Each citizen is one indexed mesh. Only the two little shoes and trouser cuffs
change pose, so coats, apron details, faces and hats stay solid during a step.
"""
import json
import struct
from math import atan2, cos, pi, sin, sqrt
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[1] / "src/client/art/residents"
STYLES = ("plain", "sailor", "gardener", "rambler", "staff", "baker", "angler")
PAINT = {
    "shirt": ("77aaa1", 1), "hat": ("dfbe86", 2), "band": ("54777c", 3),
    "skin": ("d9a384", 4), "hair": ("655043", 5), "pants": ("506475", 6),
    "stripe": ("e7d9b9", 7), "ivory": ("fff0d5", 0), "ocean": ("314e64", 0),
    "brass": ("dda952", 0), "leather": ("a76849", 0), "welt": ("77513f", 0),
    "graphite": ("26394b", 0), "silver": ("d4e9eb", 0), "foam": ("a4fff0", 0),
    "lagoon": ("00c8c4", 0), "cobalt": ("1875a6", 0), "sun": ("ffc55e", 0),
    "shoe": ("4e4442", 0), "sole": ("776b60", 0), "tomato": ("bd634f", 0),
}


def oval(sides):
    return [(sin(2*pi*(i+.5)/sides), cos(2*pi*(i+.5)/sides)) for i in range(sides)]


def rectangle(corner):
    # Circular corners leave the garment front flat enough for its appliques.
    outline = []
    for quadrant,(cx,cz) in enumerate(((1,1),(1,-1),(-1,-1),(-1,1))):
        for k in range(5):
            angle=(quadrant+k/4)*pi/2
            outline.append(((1-corner)*cx+corner*sin(angle),
                            (1-corner)*cz+corner*cos(angle)))
    return outline


def unit(v):
    return v/np.maximum(np.linalg.norm(v,axis=-1,keepdims=True),1e-12)


class Figure:
    def __init__(self):
        self.points, self.normals, self.indices = [], [], []
        self.regions, self.leg = [], []

    def face(self, polygon, paint):
        points = np.asarray(polygon, dtype=float)
        normal = unit(np.sum(np.cross(points,np.roll(points,-1,axis=0)),axis=0))
        start = len(self.points)
        for point in points:
            self.points.append(point)
            self.normals.append(normal)
            self.regions.append(paint)
            self.leg.append(0)
        for j in range(1,len(points)-1):
            self.indices.extend((start,start+j,start+j+1))

    def loft(self, outline, profile, *, center=(0,0), shape=None, leg=0, panel_paint=None):
        """Round over each profile corner and carry its paint seam through the bevel."""
        guides=[]
        paints=[row[3] for row in profile]
        for row,(y,w,d,_) in enumerate(profile):
            ring=[]
            for i,(u,v) in enumerate(outline):
                x,h,z=u*w,y,v*d
                if shape:
                    x,h,z=shape(row,i,u,v,x,h,z)
                ring.append((center[0]+x,h,center[1]+z))
            guides.append(np.asarray(ring))

        rings=[guides[0]]
        bands=[paints[0]]
        for i in range(1,len(guides)-1):
            p=guides[i]
            incoming=unit(p-guides[i-1])
            outgoing=unit(guides[i+1]-p)
            if np.min(np.sum(incoming*outgoing,axis=1))>.90:
                # Gentle arcs already shade smoothly through this control ring.
                rings.append(p)
                bands.append(paints[i])
                continue
            a=p+.32*(guides[i-1]-p)
            b=p+.32*(guides[i+1]-p)
            for t in (0,.5,1):
                rings.append((1-t)**2*a + 2*t*(1-t)*p + t*t*b)
                bands.append(paints[i if t<=.5 else i+1])
        rings.append(guides[-1])
        bands.append(paints[-1])

        sides=len(outline)
        vertices={}
        def vertex(row,col,paint):
            key=(row,col,paint)
            if key not in vertices:
                vertices[key]=len(self.points)
                self.points.append(rings[row][col])
                self.normals.append(normals[row][col])
                self.regions.append(paint)
                self.leg.append(leg)
            return vertices[key]

        normals=[]
        for row,ring in enumerate(rings):
            across=unit(ring-np.roll(ring,1,axis=0))+unit(np.roll(ring,-1,axis=0)-ring)
            up=unit(ring-rings[max(0,row-1)])+unit(rings[min(row+1,len(rings)-1)]-ring)
            normals.append(unit(np.cross(across,up)))
        for row in range(1,len(rings)):
            for i in range(sides):
                mat=panel_paint(bands[row],i,sides) if panel_paint else bands[row]
                j=(i+1)%sides
                a,b,c,d=(vertex(r,k,mat) for r,k in ((row-1,i),(row-1,j),(row,j),(row,i)))
                self.indices.extend((a,b,c,a,c,d))
        for row,direction in ((0,-1),(-1,1)):
            ring=rings[row]
            start=len(self.points)
            self.points.extend([ring.mean(axis=0),*ring])
            self.normals.extend([(0,direction,0)]*(sides+1))
            self.regions.extend([bands[row]]*(sides+1))
            self.leg.extend([leg]*(sides+1))
            for i in range(sides):
                a,b=start+1+i,start+1+(i+1)%sides
                self.indices.extend((start,a,b) if direction>0 else (start,b,a))

    def piping(self, path, radius, paint, sides=8, closed=False):
        """Round welts, net cord and eyewear temples, swept along the given centerline."""
        path=np.asarray(path,dtype=float)
        rings=[]
        start=len(self.points)
        last_u=None
        for i,point in enumerate(path):
            prev=path[(i-1)%len(path)] if closed or i else point
            nxt=path[(i+1)%len(path)] if closed or i+1<len(path) else point
            tangent=unit(nxt-prev)
            axis=last_u if last_u is not None else np.eye(3)[np.argmin(np.abs(tangent))]
            u=unit(axis-tangent*np.dot(axis,tangent))
            v=np.cross(tangent,u)
            last_u=u
            normals=[cos(2*pi*j/sides)*u+sin(2*pi*j/sides)*v for j in range(sides)]
            ring=[point+radius*n for n in normals]
            rings.append(ring)
            self.points.extend(ring)
            self.normals.extend(normals)
            self.regions.extend([paint]*sides)
            self.leg.extend([0]*sides)
        for i in range(len(path) if closed else len(path)-1):
            k=(i+1)%len(path)
            for j in range(sides):
                n=(j+1)%sides
                a,b,c,d=[start+row*sides+col for row,col in ((i,j),(i,n),(k,n),(k,j))]
                self.indices.extend((a,b,d,b,c,d))
        if not closed:
            self.face(rings[0][::-1],paint)
            self.face(rings[-1],paint)

    def panel(self, xy, paint, depth):
        # The garment's front is planar in each band. Clip decals into those
        # bands so a long bib or strap follows its contour even at the waist.
        polygon = list(xy)
        for lo,hi in zip(COAT,COAT[1:]):
            clipped = polygon
            for bound,above in [(lo[0],True),(hi[0],False)]:
                if not clipped: break
                new = []
                for a,b in zip(clipped,clipped[1:]+clipped[:1]):
                    inside_a = a[1]>=bound if above else a[1]<=bound
                    inside_b = b[1]>=bound if above else b[1]<=bound
                    if inside_a != inside_b:
                        t = (bound-a[1])/(b[1]-a[1])
                        new.append((a[0]+t*(b[0]-a[0]),bound))
                    if inside_b: new.append(b)
                clipped = new
            if len(clipped)<3: continue
            # Convex patches, occasionally clipped exactly through an endpoint.
            verts = list(dict.fromkeys((round(x,7),round(y,7)) for x,y in clipped))
            if len(verts)<3: continue
            area = sum(a[0]*b[1]-b[0]*a[1] for a,b in zip(verts,verts[1:]+verts[:1]))
            if abs(area)<1e-9: continue
            if area<0: verts.reverse()
            vertices=[(x,y,np.interp(y,[lo[0],hi[0]],[lo[2],hi[2]])+depth) for x,y in verts]
            self.face(vertices,paint)

    def applique(self, xy, paint, depth, rise):
        """A folded edge and raised fabric face sharing the coat's curvature."""
        corners=np.asarray(xy,dtype=float)
        next_corner=np.roll(corners,-1,axis=0)
        if np.sum(corners[:,0]*next_corner[:,1]-corners[:,1]*next_corner[:,0])<0:
            corners=corners[::-1]
        rim=[]
        for i,p in enumerate(corners):
            a,b=corners[i-1]-p,corners[(i+1)%len(corners)]-p
            a=p+unit(a)*min(.007,np.linalg.norm(a)*.2)
            b=p+unit(b)*min(.007,np.linalg.norm(b)*.2)
            rim.extend((a,.25*(a+2*p+b),b))
        rim=np.asarray(rim)
        inner=rim.mean(axis=0)+.91*(rim-rim.mean(axis=0))
        def xyz(row,z):
            return [(x,y,np.interp(y,[r[0] for r in COAT],[r[2] for r in COAT])+z) for x,y in row]
        lower,upper=xyz(rim,depth),xyz(inner,depth+rise)
        for i in range(len(rim)):
            j=(i+1)%len(rim)
            self.face([lower[i],lower[j],upper[j],upper[i]],paint)
        self.panel(inner.tolist(),paint,depth+rise)

    def stud(self,x,y,r,paint,depth):
        z=np.interp(y,[row[0] for row in COAT],[row[2] for row in COAT])+depth
        # The pin's rolled brass edge catches a highlight as the wearer turns.
        def outer(t):
            return (x+r*cos(t),y+r*sin(t),z)
        def inner(t):
            return (x+.73*r*cos(t),y+.73*r*sin(t),z+.38*r)
        for i in range(12):
            a,b=2*pi*i/12,2*pi*(i+1)/12
            self.face([outer(a),outer(b),inner(b),inner(a)],paint)
            self.face([inner(a),inner(b),(x,y,z+.50*r)],paint)


# A weighted playing-piece silhouette: bevel on the coat hem, wide shoulders,
# narrow neckline and a flat front for tiny readable uniform details.
COAT = [(.165,.203,.137),(.172,.209,.143),(.185,.211,.146),(.205,.209,.146),(.290,.196,.140),
        (.458,.170,.121),(.493,.165,.119),(.508,.158,.115),(.525,.140,.106),(.540,.112,.090),(.546,.077,.071)]


def core(m,style):
    for side in (-1,1):
        m.loft(rectangle(.45),[(.006,.081,.089,"sole"),(.018,.095,.106,"sole"),
               (.038,.096,.108,"shoe"),(.066,.090,.100,"shoe"),(.082,.077,.075,"shoe")],
               center=(side*.098,.021),leg=side)
        m.loft(rectangle(.22),[(.047,.075,.074,"pants"),(.069,.085,.090,"pants"),
               (.129,.088,.094,"pants"),(.202,.082,.092,"pants")],
               center=(side*.095,-.002),leg=side)
    m.loft(rectangle(.33),[(.112,.175,.100,"pants"),(.132,.190,.116,"pants"),
                           (.207,.186,.123,"pants")])
    profile = [(y,w,d,"shirt") for y,w,d in COAT]
    if style=="rambler":
        for y in (.274,.304,.353,.382,.431,.460):
            w,d = [np.interp(y,[r[0] for r in COAT],[r[i] for r in COAT]) for i in (1,2)]
            profile.append((y,w,d,"shirt"))
        profile.sort()
        profile = [(y,w,d,"stripe" if any(lo<y<=hi for lo,hi in
                    ((.274,.304),(.353,.382),(.431,.460))) else mat) for y,w,d,mat in profile]
    m.loft(rectangle(.33),profile)
    m.loft(oval(40),[(.526,.066,.062,"skin"),(.584,.067,.066,"skin")])
    m.loft(oval(40),[(.554,.072,.074,"skin"),(.564,.103,.097,"skin"),(.582,.132,.124,"skin"),
           (.611,.147,.137,"skin"),(.654,.155,.145,"skin"),(.707,.157,.147,"skin"),(.744,.154,.145,"skin"),(.798,.149,.142,"skin"),
           (.841,.129,.128,"skin"),(.860,.080,.085,"skin")])


def hair(m,style):
    # A carved fringe with an asymmetric hanging corner and a high bare temple.
    # Long hair gets a separate gathered knot, visible from the usual overhead camera.
    long = style=="rambler"
    if style not in ("plain","rambler"):
        # Hats include the crown. Only a short hairline below the rim is visible.
        def under_brim(row,i,u,v,x,y,z):
            if row==0: y += .034*max(0,v) - .023*max(0,-v)
            return x,y,z
        m.loft(oval(40),[(.721,.155,.147,"hair"),(.764,.157,.150,"hair"),
               (.786,.146,.138,"hair"),(.799,.128,.121,"hair")],shape=under_brim)
        return
    def sculpt(row,i,u,v,x,y,z):
        if row<=1:
            side = max(0,1-abs(v))
            front = max(0,v)
            fringe = .020*(u+.35) - .043*max(0,1-abs(u+.43)/.45)
            y += front*(.052+fringe) - .010*side
            if long: y-=.091*(1-front)**2
        if row>=3:
            x-=.014 if long else .017
            y+=.014*(-u)*max(0,v)
        # Quiet ridges follow the sweep of the hair, broad enough to read from above.
        arc=atan2(u,v)
        wave=.0035*cos(7*arc+row*.48)*sin(pi*row/6)
        return x+wave*u,y+.55*wave,z+wave*v
    m.loft(oval(48),[(.701,.155,.148,"hair"),(.713,.163,.155,"hair"),
           (.800,.168,.158,"hair"),(.851,.155,.149,"hair"),
           (.877,.118,.113,"hair"),(.892,.076,.078,"hair"),(.899,.022,.023,"hair")],shape=sculpt)
    if long:
        m.loft(oval(32),[(.814,.047,.053,"hair"),(.837,.072,.070,"hair"),
               (.890,.076,.072,"hair"),(.924,.061,.060,"hair"),(.938,.039,.040,"hair"),(.943,.014,.014,"hair")],
               center=(.066,-.116))


def angling_cap(m):
    # Six-panel tournament cap. The underside and the rolled edge of the peak
    # are visible independently of the crown when the camera orbits the pier.
    def peak(row,i,u,v,x,y,z):
        return x,y-.023*u*u+.012*v,z
    m.loft(oval(48),[(.762,.137,.094,"graphite"),(.769,.173,.104,"graphite"),
           (.778,.180,.108,"sun"),(.786,.178,.106,"hat"),(.791,.167,.098,"hat")],
           center=(0,.141),shape=peak)
    crown=[(.763,.158,.150,"graphite"),(.775,.172,.160,"band"),(.797,.170,.158,"band"),
           (.826,.167,.155,"hat"),(.872,.160,.147,"hat"),(.908,.130,.122,"hat"),
           (.927,.089,.085,"hat"),(.935,.040,.039,"hat")]
    def panels(paint,i,n):
        front=cos(2*pi*(i+1)/n)
        if paint=="hat" and front>.48: return "ivory"
        if paint=="hat" and front<-.50: return "band"
        return paint
    m.loft(oval(48),crown,panel_paint=panels)
    m.loft(oval(16),[(.933,.022,.022,"sun"),(.940,.023,.023,"hat"),(.947,.014,.014,"hat")])
    # The team crest is a sailfish stitched onto the ivory front panel.
    def badge(coords,paint,clearance=.004):
        points=[]
        for x,y in coords:
            width=np.interp(y,[r[0] for r in crown],[r[1] for r in crown])
            depth=np.interp(y,[r[0] for r in crown],[r[2] for r in crown])
            points.append((x,y,depth*sqrt(max(0,1-(x/width)**2))+clearance))
        if np.cross(np.subtract(points[1],points[0]),np.subtract(points[2],points[0]))[2]<0:
            points.reverse()
        m.face(points,paint)
    badge([(-.046,.845),(-.018,.863),(.019,.865),(.064,.858),(.018,.845),(-.014,.836)],"ocean",.008)
    badge([(-.045,.847),(-.067,.869),(-.062,.836)],"ocean",.008)
    badge([(-.022,.860),(-.010,.882),(.014,.864)],"hat",.008)
    for side in (-1,1):
        # Bound seams arch from the crown to the cheek panels.
        a=side*1.04
        m.piping([(sin(a)*w,y,cos(a)*d) for y,w,d,_ in crown[2:]],.003,"sun",6)


def polarised_glasses(m):
    # Sweep the lenses around the cheeks. The mirror gradient and a sliver of
    # reflected sky are baked into the glass rather than depending on an HDR map.
    def at(angle,y,r):
        return (sin(angle)*r,y,cos(angle)*(r-.008))
    m.piping([at(a,.698,.162) for a in np.linspace(-2.1,2.1,32)],.008,"graphite")
    for side in (-1,1):
        for rim in (True,False):
            panel=[]
            for i in range(13):
                u=i/12
                angle=side*((.041 if rim else .089)+u*(1.12 if rim else 1.02))
                taper=abs(2*u-1)**3
                lo=(.638 if rim else .645)+.016*taper+.006*u
                hi=(.711 if rim else .705)-.007*taper+.005*u
                radius=.165 if rim else .169
                panel.append((angle,lo,hi,radius))
            for left,right in zip(panel,panel[1:]):
                shades=[(0,1,"graphite","graphite")] if rim else [
                    (0,.26,"cobalt","lagoon"),(.26,.62,"lagoon","cobalt"),(.62,1,"cobalt","ocean")]
                for low,high,lower,upper in shades:
                    points=[at(a,lo+(hi-lo)*t,r) for (a,lo,hi,r),t in
                            ((left,low),(right,low),(right,high),(left,high))]
                    paints=[lower,lower,upper,upper]
                    if side<0:
                        points.reverse()
                        paints.reverse()
                    m.face(points,lower)
                    m.regions[-4:]=paints
        # An angled sky glint is confined to one side of each lens.
        gleam=[at(side*a,y,.1705) for a,y in ((.38,.697),(.48,.699),(.70,.680),(.57,.683))]
        if np.cross(np.subtract(gleam[1],gleam[0]),np.subtract(gleam[2],gleam[0]))[2]<0:
            gleam.reverse()
        m.face(gleam,"foam")


def angling_vest(m):
    # The foam flotation yoke and zipped tackle pouches project in front of the
    # jersey, with a darker flexible section where the wearer's elbows bend.
    m.loft(rectangle(.49),[(.212,.206,.148,"graphite"),(.230,.222,.162,"band"),
           (.257,.220,.163,"band"),(.355,.203,.153,"band"),(.437,.186,.145,"band"),
           (.453,.184,.146,"ivory"),(.480,.186,.150,"hat"),(.505,.177,.144,"hat"),
           (.526,.152,.121,"hat"),(.540,.110,.088,"hat")])
    m.loft(oval(30),[(.531,.097,.088,"graphite"),(.541,.102,.091,"band"),
           (.562,.096,.084,"sun"),(.570,.083,.078,"band")])
    for side in (-1,1):
        # Fat shoulder straps, two tiers of gusseted pocket and zipper pulls.
        m.applique([(side*.145,.507),(side*.081,.532),(side*.042,.440),
                    (side*.065,.406),(side*.100,.431)],"hat",.030,.015)
        m.applique([(side*.119,.504),(side*.095,.510),(side*.066,.462),
                    (side*.088,.457)],"ivory",.051,.003)
        for y,w,h in ((.365,.060,.040),(.263,.085,.047)):
            x=side*(.096 if y>.3 else .107)
            bag=[(x-w,y+h),(x+w,y+h),(x+w,y-h*.78),(x+w*.75,y-h),
                 (x-w*.75,y-h),(x-w,y-h*.72)]
            m.applique(bag,"graphite",.032,.023)
            m.applique([(x-w*.96,y+h*.94),(x+w*.96,y+h*.94),
                        (x+w*.90,y+h*.09),(x-w*.90,y+h*.05)],"hat",.058,.007)
            m.panel([(x-w*.83,y+h*.28),(x+w*.83,y+h*.28),
                     (x+w*.83,y+h*.13),(x-w*.83,y+h*.13)],"ivory",.067)
            m.applique([(x+w*.48,y+h*.30),(x+w*.61,y+h*.30),
                        (x+w*.58,y-h*.36),(x+w*.44,y-h*.33)],"sun",.069,.003)
    m.panel([(-.009,.515),(.008,.515),(.008,.229),(-.009,.229)],"silver",.038)
    m.stud(.013,.418,.010,"sun",.049)
    # Narrow rear pack clipped to the net shaft.
    m.loft(rectangle(.50),[(.233,.123,.049,"graphite"),(.247,.143,.060,"band"),
           (.270,.148,.066,"hat"),(.286,.148,.068,"ivory"),(.305,.145,.066,"band"),
           (.389,.136,.060,"band"),(.402,.137,.062,"sun"),(.423,.131,.058,"hat"),
           (.438,.112,.050,"hat")],center=(.016,-.148))


def landing_net(m):
    # The opening stays empty. Diamond knots hang in successively smaller
    # rings behind and below the hoop, gathering into a soft pouch at the base.
    def knot(angle,t):
        width=max(.055,(1-t*t)**.68)
        v=cos(angle)*width
        u=sin(angle)*width
        return np.array((-.260-.070*v+.147*u*(.96+.16*v)-.072*t,
                         .790+.179*v-.160*t, -.201-.092*v+.046*u-.195*t))
    rim=[knot(2*pi*i/48,0) for i in range(48)]
    m.piping(rim,.011,"sun",10,True)
    m.piping([pt+[0,0,-.008] for pt in rim],.005,"graphite",6,True)
    count,rows=13,7
    twist=pi/count
    for sign in (-1,1):
        for i in range(count):
            cord=[knot(2*pi*i/count+sign*j*twist,j/rows) for j in range(rows+1)]
            m.piping(cord,.0031,"ocean",5)
    m.piping([knot(2*pi*i/count,1) for i in range(count)],.004,"band",6,True)
    socket=rim[24]
    handle=[(.049,.219,-.209),(-.063,.402,-.179),socket]
    m.piping(handle,.011,"silver")
    m.piping([handle[0],(-.018,.325,-.191)],.017,"graphite")
    m.piping([socket+(.018,-.031,-.009),socket],.019,"hat")


def headwear(m,style):
    if style in ("plain","rambler"): return
    if style=="angler":
        angling_cap(m)
        polarised_glasses(m)
    elif style=="gardener":
        def brim(row,i,u,v,x,y,z):
            bend = (.013*u-.014*v+.008*u*v) if row<4 else -.005*u
            return x,y+bend,z
        m.loft(oval(48),[(.783,.151,.144,"hat"),(.772,.231,.207,"hat"),(.780,.237,.216,"hat"),
               (.791,.226,.207,"hat"),(.798,.165,.151,"hat"),(.824,.160,.147,"band"),
               (.828,.157,.144,"band"),(.859,.155,.142,"hat"),(.884,.141,.130,"hat"),(.900,.115,.105,"hat"),
               (.906,.064,.074,"hat")],shape=brim)
    elif style=="baker":
        def pleat(row,i,u,v,x,y,z):
            f=1+.075*cos(8*atan2(u,v)+row*.14) if row>=3 else 1
            return f*x-.019*max(0,row-2)/4,y+(u*.014 if row>=3 else 0),f*z
        m.loft(oval(64),[(.766,.153,.148,"ivory"),(.793,.162,.155,"ivory"),
               (.841,.156,.148,"ivory"),(.853,.194,.169,"ivory"),
               (.906,.207,.187,"ivory"),(.949,.193,.172,"ivory"),(.976,.151,.137,"ivory"),(.990,.094,.089,"ivory"),(.994,.031,.032,"ivory")],shape=pleat)
    elif style=="sailor":
        def tip(row,i,u,v,x,y,z):
            return x-.028*row/6,y+.012*u+.009*v,z
        m.loft(oval(40),[(.774,.153,.145,"ocean"),(.783,.168,.153,"ocean"),
               (.809,.168,.155,"ocean"),(.817,.176,.166,"ivory"),
               (.851,.194,.175,"ivory"),(.869,.191,.172,"ivory"),(.883,.159,.147,"ivory"),(.892,.100,.096,"ivory"),(.896,.033,.034,"ivory")],shape=tip)
    else:
        def bill(row,i,u,v,x,y,z):
            brim=.077*max(0,v)**2 if row in (1,2) else 0
            # Six stitched panels meet under the small covered top button.
            seam=max(0,cos(6*atan2(u,v)))**10 if row>=4 else 0
            return x-.0025*seam*u,y-.19*brim,z+brim-.0025*seam*v
        m.loft(oval(40),[(.761,.152,.150,"band"),(.777,.170,.161,"band"),
               (.788,.171,.161,"hat"),(.798,.166,.154,"hat"),(.831,.162,.151,"hat"),
               (.869,.129,.118,"hat"),(.884,.082,.076,"hat"),(.889,.032,.030,"hat")],shape=bill)
        m.loft(oval(20),[(.887,.018,.018,"hat"),(.892,.022,.022,"hat"),
                          (.896,.018,.018,"hat"),(.898,.007,.007,"hat")])


def clothes(m,style):
    def p(coords,paint,depth=.002):
        m.panel(coords,paint,depth)
    def pocket(x,y,w,h,paint,depth=.005):
        m.applique([(x-w,y+h),(x+w,y+h),(x+w,y),(x,y-.015),(x-w,y)],paint,depth,.003)
    if style=="angler":
        angling_vest(m)
        landing_net(m)
    elif style in ("baker","gardener"):
        apron="band"
        for side in (-1,1):
            p([(side*.117,.508),(side*.092,.526),(side*.055,.411),(side*.080,.405)],apron)
        p([(-.067,.425),(.067,.425),(.097,.318),(.141,.280),(.144,.185),(-.144,.185),
           (-.141,.280),(-.097,.318)],apron)
        pocket(0,.247,.057,.035,"shirt" if style=="gardener" else "ivory")
        for x in (-.055,.055): m.stud(x,.411,.008,"brass",.007)
        if style=="baker":
            p([(-.086,.534),(.077,.534),(.018,.490),(-.028,.491)],"tomato",.006)
            p([(.013,.502),(.038,.481),(.022,.454),(-.003,.488)],"tomato",.007)
    elif style=="sailor":
        p([(-.117,.524),(.117,.524),(0,.389)],"ocean")
        p([(-.093,.523),(.091,.523),(0,.414)],"ivory",.004)
        p([(-.065,.527),(.064,.527),(0,.449)],"ocean",.006)
        p([(-.018,.458),(.014,.458),(.031,.388),(.004,.401),(-.016,.374)],"brass",.009)
        for x in (-.074,.074):
            for y in (.270,.311): m.stud(x,y,.010,"brass",.005)
    elif style=="rambler":
        # The shoulder strap meets a thick leather satchel at the left hip.
        p([(-.126,.519),(-.099,.526),(.123,.251),(.097,.244)],"welt",.006)
        m.applique([(.016,.306),(.141,.306),(.145,.222),(.123,.208),(.024,.211)],"leather",.008,.013)
        m.applique([(.014,.307),(.141,.307),(.139,.276),(.079,.262),(.015,.279)],"welt",.021,.006)
        m.stud(.077,.277,.008,"brass",.028)
    elif style=="plain":
        p([(-.084,.532),(.086,.532),(.014,.361),(-.012,.361)],"ivory")
        m.applique([(-.087,.529),(-.118,.488),(-.079,.474),(-.089,.454),(.006,.347)],"band",.004,.005)
        m.applique([(.086,.529),(.118,.488),(.079,.474),(.088,.454),(.006,.347)],"band",.004,.005)
        for y in (.245,.306): m.stud(.010,y,.008,"brass",.004)
    elif style=="staff":
        p([(-.080,.530),(.079,.530),(0,.465)],"ivory")
        for side in (-1,1):
            p([(side*.099,.522),(side*.065,.535),(0,.482),(side*.067,.462)],"band",.005)
        p([(-.010,.467),(.006,.467),(.006,.178),(-.010,.178)],"band")
        pocket(.084,.349,.039,.046,"band")
        p([(.064,.395),(.073,.395),(.076,.422),(.067,.422)],"brass",.004)


def posed(points,leg,phase=None):
    pos = points.copy()
    weight=np.clip((.200-points[:,1])/.115,0,1)
    for side in (-1,1):
        foot=(leg==side)*weight
        if phase is None:
            pos[:,2]+=foot*.125
            pos[:,1]+=foot*.105
        else:
            pos[:,2]+=foot*side*.072*sin(phase)
            pos[:,1]+=foot*.025*max(0,side*cos(phase))
    return pos


def export(style):
    m=Figure()
    core(m,style)
    hair(m,style)
    headwear(m,style)
    clothes(m,style)
    views,accessors,blob=[],[],bytearray()
    def accessor(data,dtype,kind,*,bounds=False,normalized=False,sparse=False):
        arr=np.asarray(data,dtype=dtype)
        def view(values):
            blob.extend(bytes((-len(blob))%4))
            start=len(blob)
            blob.extend(values.tobytes())
            views.append(dict(buffer=0,byteOffset=start,byteLength=len(blob)-start))
            return len(views)-1
        a=dict(componentType={"<f4":5126,"<u2":5123,"u1":5121}[dtype],type=kind,count=len(arr))
        if sparse:
            ids=np.flatnonzero(np.any(abs(arr)>1e-8,axis=1))
            a["sparse"]=dict(count=len(ids),indices=dict(bufferView=view(ids.astype("<u2")),componentType=5123),
                             values=dict(bufferView=view(arr[ids])))
        else: a["bufferView"]=view(arr)
        if bounds: a.update(min=np.atleast_1d(arr.min(axis=0)).tolist(),max=np.atleast_1d(arr.max(axis=0)).tolist())
        if normalized: a["normalized"]=True
        accessors.append(a)
        return len(accessors)-1
    points=np.asarray(m.points)
    leg=np.asarray(m.leg)
    colors,slots=[],[]
    for name in m.regions:
        color,slot=PAINT[name]
        srgb=np.array([int(color[i:i+2],16)/255 for i in (0,2,4)])
        linear=np.where(srgb<=.04045,srgb/12.92,((srgb+.055)/1.055)**2.4)
        colors.append([*np.rint(255*linear),255])
        slots.append(slot)
    attrs=dict(POSITION=accessor(points,"<f4","VEC3",bounds=True),NORMAL=accessor(m.normals,"<f4","VEC3"),
               COLOR_0=accessor(colors,"u1","VEC4",normalized=True),_DYE=accessor(slots,"u1","SCALAR"))
    # The fishing guide is stationed at a pier. Its standing base and seated
    # morph are sufficient; street residents also use eight walking phases.
    walk_phases=[] if style=="angler" else [2*pi*k/8 for k in range(8)]
    poses=[*walk_phases,None]
    targets=[dict(POSITION=accessor(posed(points,leg,phase)-points,
                                      "<f4","VEC3",bounds=True,sparse=True)) for phase in poses]
    primitive=dict(attributes=attrs,indices=accessor(m.indices,"<u2","SCALAR"),material=0,targets=targets)
    names=[f"Step {i+1}" for i in range(len(walk_phases))]+["Seated"]
    mesh=dict(name=style,primitives=[primitive],weights=[0]*len(poses),extras=dict(targetNames=names))
    def clip(name,times,weights):
        return dict(name=name,samplers=[dict(input=accessor(times,"<f4","SCALAR",bounds=True),
                    output=accessor(weights,"<f4","SCALAR"),interpolation="LINEAR")],
                    channels=[dict(sampler=0,target=dict(node=0,path="weights"))])
    count=len(poses)
    clips=[clip("Walk",np.arange(9)*.095,np.eye(count)[[0,1,2,3,4,5,6,7,0]].flatten())] if walk_phases else []
    clips.append(clip("Take a seat",[0,.4],np.r_[np.zeros(count),np.eye(count)[-1]]))
    data=dict(asset=dict(version="2.0",generator="Lands citizen workshop"),scene=0,scenes=[dict(nodes=[0])],
              nodes=[dict(name=style,mesh=0)],meshes=[mesh],animations=clips,
              materials=[dict(name="Painted wood",pbrMetallicRoughness=dict(metallicFactor=0,roughnessFactor=.72))],
              buffers=[dict(byteLength=len(blob))],bufferViews=views,accessors=accessors)
    header=json.dumps(data,separators=(",",":")).encode()
    header+=b" "*((-len(header))%4)
    blob.extend(bytes((-len(blob))%4))
    chunks=struct.pack("<I4s",len(header),b"JSON")+header+struct.pack("<I4s",len(blob),b"BIN\0")+blob
    (OUT/(style+".glb")).write_bytes(struct.pack("<4sII",b"glTF",2,12+len(chunks))+chunks)
    print(style,len(m.indices)//3,"triangles,",12+len(chunks),"bytes")


if __name__=="__main__":
    for style in STYLES: export(style)

