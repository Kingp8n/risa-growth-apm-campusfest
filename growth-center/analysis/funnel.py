import pandas as pd, sys
pd.set_option('display.width',250); pd.set_option('display.max_columns',30)
X=pd.ExcelFile(sys.argv[1]); T={s:X.parse(s) for s in X.sheet_names}
P=T['People'].drop_duplicates('person_id'); I=T['Interest and Engagement'].drop_duplicates('interaction_id')
R=T['Registrations'].drop_duplicates('registration_id'); H=T['Registration History'].drop_duplicates('history_id').sort_values(['effective_at','history_id'])
C=T['Check-ins'].drop_duplicates('event_id'); D=T['Daily Marketing'].drop_duplicates('activity_id')
L=H.groupby('registration_id').tail(1)[['registration_id','status']]
R=R.merge(L,on='registration_id',how='left').merge(P[['person_id','person_type','first_campaign_name']],on='person_id',how='left')
print('reg person types',R.person_type.value_counts().to_dict())
C=C.merge(P[['person_id','person_type']],on='person_id')
V=C[(C.result=='admitted')&(C.verification=='verified')&(C.person_type=='external')]
vis=set(V.person_id)
R['attended']=R.person_id.isin(vis)
Re=R[R.person_type=='external']
g=Re.groupby('campaign_name').agg(regs=('registration_id','count'),confirmed=('status',lambda s:(s=='confirmed').sum()),cancelled=('status',lambda s:(s=='cancelled').sum()),waitlisted=('status',lambda s:(s=='waitlisted').sum()),attended=('attended','sum'))
Pe=P[P.person_type=='external']
g['identified']=Pe.groupby('first_campaign_name').size()
s=D.groupby('campaign_name')[['impressions','clicks','landing_page_sessions','registration_starts','marketing_spend_inr']].sum()
g=g.join(s)
g['id_to_reg']=g.regs/g.identified; g['show_rate']=g.attended/g.regs; g['conf_show']=g.attended/g.confirmed
g['cpa_attendee']=g.marketing_spend_inr/g.attended; g['cpreg']=g.marketing_spend_inr/g.regs; g['ctr']=g.clicks/g.impressions
print(g.round(3).to_string()); print(g[['regs','confirmed','attended','identified','marketing_spend_inr']].sum())
print('status x attended', pd.crosstab(Re.status,Re.attended))
# visitors without registration
vr=V.drop_duplicates('person_id').merge(P[['person_id','first_touch_source','first_campaign_name']],on='person_id')
print('visitors by first touch',vr.first_touch_source.value_counts().to_dict())
print('visitor reg null',V.drop_duplicates('person_id').registration_id.isna().sum())
# registration timing
Re['wk']=(pd.Timestamp('2025-04-12')-Re.registered_at).dt.days
Re['bucket']=pd.cut(Re.wk,[-1,3,7,14,28,60,120])
print(Re.groupby('bucket').agg(n=('attended','size'),show=('attended','mean')))
# engagement effects
Ie=I.groupby(['person_id','event_type']).size().unstack(fill_value=0)>0
Re2=Re.merge(Ie,left_on='person_id',right_index=True,how='left').fillna(False)
for col in ['brochure_download','event_question_submitted','nurture_email_opened','nurture_email_clicked','opted_out']:
    print(col, Re2.groupby(col).attended.agg(['size','mean']).round(3).to_dict())
print('interactions by campaign/type'); print(pd.crosstab(I.campaign_name,I.event_type))
# weekly regs
print(Re.groupby(Re.registered_at.dt.to_period('W')).size().to_string())
print(D.groupby(D.activity_date.dt.to_period('W')).marketing_spend_inr.sum().to_string())
